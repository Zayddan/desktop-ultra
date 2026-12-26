// Settings › Alerts: what the server watches for, what it found, and where
// alerts go besides the menu bar (this browser's notifications, a webhook).
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, type AlertRule, type AlertRuleKey, type AlertRules, type AlertsState, type WebhookFormat } from "../api";
import { withAdmin } from "../admin";
import { alertText, openAlert } from "../alerts";
import { session, uiPrefs } from "../state";
import type { AppId } from "../wm/store";
import { errText, Hero, Switch, TextInput, Tile } from "../ui/form";
import { G } from "../ui/glyphs";
import { confirmAction, toast } from "../ui/overlays";
import { inString, PLACEHOLDERS, render, sample, STARTER } from "./webhookmessage";
import { locale, t } from "../i18n";

const FORMATS: { id: WebhookFormat; label: string }[] = [
  { id: "slack", label: "Slack" },
  { id: "discord", label: "Discord" },
  { id: "ntfy", label: "ntfy" },
  { id: "json", label: "JSON" },
];

const FORMAT_HINT: Record<WebhookFormat, string> = {
  slack: t("alerts.hintSlack"),
  discord: t("alerts.hintDiscord"),
  ntfy: t("alerts.hintNtfy"),
  json: t("alerts.hintJson"),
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
  /** of the thresholds, % when missing */
  unit?: string;
}

const SECTIONS: { title: string; rules: RuleInfo[] }[] = [
  {
    title: t("alerts.system"),
    rules: [
      { key: "cpu", title: t("alerts.cpu"), hint: t("alerts.cpuHint"), thresholds: [70, 80, 90, 95], minutes: [5, 10, 15, 30, 60] },
      { key: "memory", title: t("alerts.memory"), hint: t("alerts.memoryHint"), thresholds: [70, 80, 90, 95], minutes: [5, 10, 15, 30, 60] },
      { key: "temp", title: t("alerts.temp"), hint: t("alerts.tempHint"), thresholds: [70, 75, 80, 85, 90, 95], minutes: [5, 10, 15, 30], unit: " °C" },
      { key: "disk", title: t("alerts.disk"), hint: t("alerts.diskHint"), thresholds: [80, 85, 90, 95] },
      { key: "drives", title: t("alerts.drive"), hint: t("alerts.driveHint") },
      { key: "pools", title: t("alerts.pool"), hint: t("alerts.poolHint") },
    ],
  },
  {
    title: t("alerts.servicesContainers"),
    rules: [
      { key: "services", title: t("alerts.service"), hint: t("alerts.serviceHint") },
      { key: "tasks", title: t("alerts.task"), hint: t("alerts.taskHint") },
      { key: "containers", title: t("alerts.container"), hint: t("alerts.containerHint") },
      { key: "images", title: t("alerts.image"), hint: t("alerts.imageHint") },
    ],
  },
  {
    title: t("alerts.updates"),
    rules: [
      { key: "security", title: t("alerts.security"), hint: t("alerts.securityHint") },
      { key: "updates", title: t("alerts.any"), hint: t("alerts.anyHint") },
      { key: "reboot", title: t("alerts.reboot"), hint: t("alerts.rebootHint") },
    ],
  },
];

/** the rule an alert comes from, as the server decides it */
function ruleOf(id: string): AlertRuleKey {
  if (id === "updates:security") return "security";
  if (id === "updates:reboot") return "reboot";
  const map: Record<string, AlertRuleKey> = { cpu: "cpu", memory: "memory", temp: "temp", disk: "disk", drive: "drives", pool: "pools", service: "services", task: "tasks", container: "containers", image: "images", updates: "updates" };
  return map[id.split(":")[0]] ?? "services";
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const clock = (t: number) =>
  new Intl.DateTimeFormat(locale(), { weekday: "short", hour: uiPrefs.clock24 ? "2-digit" : "numeric", minute: "2-digit", hourCycle: uiPrefs.clock24 ? "h23" : "h12" }).format(t);
const ago = (ms: number, now: number) => {
  const m = Math.round((now - ms) / 60_000);
  return m < 1 ? t("alerts.justNow") : m < 60 ? t("alerts.minutesAgo", { count: m }) : t("alerts.onDay", { time: clock(ms) });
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

  const host = () => session()?.hostname ?? t("alerts.theServer");

  return (
    <div class="settings-scroll al-page" aria-label={t("alerts.title")}>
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
        {rulesError() || t("alerts.checkedNote", { host: host() })}
      </p>

      <section class="pref-group">
        <h3 class="pref-title">{t("alerts.sendTo")}</h3>
        <div class="pref-box">
          <div class="al-rule">
            <Tile glyph={G.menubar} />
            <div class="al-rule-text">
              <strong>{t("alerts.menuBar")}</strong>
              <small>{t("alerts.menuBarHint")}</small>
            </div>
            <span class="al-always">{t("server.always")}</span>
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
    if (!props.state) return props.error ? t("alerts.cantRead") : t("admin.checking");
    if (!props.state.checked) return t("admin.checking");
    return n === 0 ? t("alerts.allFine") : t("alerts.needAttention", { count: n });
  };
  return (
    <Hero
      glyph={list().length ? G.warn : G.ok}
      tone={list().length ? "err" : props.state?.checked ? "ok" : "off"}
      title={title()}
      subtitle={props.error || (props.state?.checkedAt ? t("alerts.wasChecked", { host: props.host, ago: ago(props.state.checkedAt, props.now) }) : t("alerts.lookingAt", { host: props.host }))}
    >
      <Show when={list().length}>
        <ul class="al-firing">
          <For each={list()}>
            {(a) => (
              <li>
                <span class={["dot", a.critical ? "err" : "warn"]} />
                <span class="al-firing-text">{alertText(a)}</span>
                <button class="btn btn-small" onClick={() => openAlert({ ...a, app: a.app as AppId })}>
                  {t("common.open")}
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
            <span class="al-now">{props.firing > 1 ? t("alerts.nNow", { n: props.firing }) : t("alerts.now")}</span>
          </Show>
        </strong>
        <small>{props.info.hint}</small>
        <Show when={on() && props.info.thresholds}>
          <div class="al-params">
            <span>{props.info.key === "disk" ? t("alerts.whenMore") : t("alerts.above")}</span>
            <Pick name={`${props.info.title}: ${props.info.key === "disk" ? t("alerts.whenMore") : t("alerts.above")}`} value={props.rule?.threshold ?? 90} options={props.info.thresholds!} label={(v) => `${v}${props.info.unit ?? "%"}`} onChange={(v) => props.onChange({ threshold: v })} />
            <Show when={props.info.minutes} fallback={<span>{t("alerts.full")}</span>}>
              <span>{t("alerts.for")}</span>
              <Pick name={`${props.info.title}: ${t("alerts.for")}`} value={props.rule?.minutes ?? 10} options={props.info.minutes!} label={(v) => (v === 60 ? t("server.hours", { count: 1 }) : t("server.minutes", { count: v }))} onChange={(v) => props.onChange({ minutes: v })} />
            </Show>
          </div>
        </Show>
      </div>
      <Switch on={on()} onChange={(v) => props.onChange({ on: v })} label={props.info.title} />
    </div>
  );
}

function Pick(props: { name: string; value: number; options: number[]; label: (v: number) => string; onChange: (v: number) => void }) {
  // a value set by hand in the file still shows
  const opts = () => (props.options.includes(props.value) ? props.options : [...props.options, props.value].sort((a, b) => a - b));
  return (
    <select class="select al-pick" aria-label={props.name} value={String(props.value)} onChange={(e) => props.onChange(Number(e.currentTarget.value))}>
      <For each={opts()}>{(v) => <option value={String(v)}>{props.label(v)}</option>}</For>
    </select>
  );
}

function BrowserRow() {
  const [perm, setPerm] = createSignal("Notification" in window ? Notification.permission : "unsupported");
  const hint = () =>
    perm() === "granted"
      ? t("alerts.bgOn")
      : perm() === "denied"
        ? t("alerts.blocked")
        : perm() === "unsupported"
          ? t("alerts.noNotif")
          : t("alerts.bgHint");
  return (
    <div class="al-rule">
      <Tile glyph={G.bell} tone={perm() === "granted" ? undefined : "off"} />
      <div class="al-rule-text">
        <strong>{t("alerts.thisBrowser")}</strong>
        <small>{hint()}</small>
      </div>
      <Show when={perm() === "default"} fallback={<span class="al-always">{perm() === "granted" ? t("alerts.on") : t("alerts.off")}</span>}>
        <button
          class="btn btn-small"
          onClick={async () => {
            await Notification.requestPermission();
            setPerm(Notification.permission);
          }}
        >
          {t("alerts.allow")}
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
    if (!h?.set) return { tone: "", text: t("alerts.notSetUp") };
    if (h.lastError) return { tone: "err", text: t("alerts.failing") };
    return { tone: "ok", text: h.lastSent ? t("alerts.sentAgo", { ago: ago(h.lastSent, props.now) }) : t("alerts.ready") };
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
      await api.setAlertWebhook({ url: url().trim(), format: fmt(), resolved: res(), template: sentTemplate(), headers: sentHeaders(), lang: locale() });
      close();
      toast(t("alerts.saved"));
      await props.reload();
    });

  const test = () =>
    run("test", async () => {
      await api.testAlertWebhook({ url: url().trim(), format: fmt(), template: sentTemplate(), headers: sentHeaders(), lang: locale() });
      toast(t("alerts.testSent"));
    });

  async function remove() {
    if (!(await confirmAction(t("alerts.removeTitle"), t("alerts.removeText"), t("common.remove"), true))) return;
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
          <strong>{t("alerts.webhook")}</strong>
          <small>
            <Show when={hook()?.set} fallback={t("alerts.webhookHint")}>
              {FORMATS.find((f) => f.id === hook()?.format)?.label}
              {hook()?.custom ? " " + t("alerts.customMsg") : ""} · <span class="al-mono">{hook()?.host}</span>
            </Show>
          </small>
        </div>
        <span class={["pill al-pill", pill().tone]}>
          <span class={["dot", pill().tone]} />
          {pill().text}
        </span>
        <Show when={!open()}>
          <button class="btn btn-small" onClick={edit}>
            {hook()?.set ? t("users.edit") : t("alerts.setUp")}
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
                <button class={{ on: fmt() === f.id }} aria-pressed={fmt() === f.id ? "true" : "false"} onClick={() => setFormat(f.id)}>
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
            placeholder={hook()?.set ? t("alerts.replacePh") : fmt() === "ntfy" ? "https://ntfy.sh/…" : "https://…"}
          />
          <small class="al-hint">{FORMAT_HINT[fmt()]} {t("alerts.secretNote")}</small>

          <Show when={fmt() === "json"}>
            <div class="al-field">
              <div class="al-field-head">
                <span>{t("alerts.message")}</span>
                <div class="segmented segmented-text">
                  <button class={{ on: !custom() }} aria-pressed={!custom() ? "true" : "false"} onClick={() => setCustom(false)}>
                    {t("alerts.standard")}
                  </button>
                  <button class={{ on: custom() }} aria-pressed={custom() ? "true" : "false"} onClick={() => setCustom(true)}>
                    {t("alerts.custom")}
                  </button>
                </div>
              </div>
              <Show
                when={custom()}
                fallback={<small class="al-hint">{t("alerts.fieldsHint")}</small>}
              >
                <textarea
                  ref={area}
                  class={["input mono al-code", { bad: invalid() }]}
                  rows={10}
                  spellcheck={false}
                  value={template()}
                  onInput={(e) => setTemplate(e.currentTarget.value)}
                  aria-label={t("alerts.message")}
                />
                <div class="al-chips" aria-label={t("alerts.placeholders")}>
                  <For each={PLACEHOLDERS}>
                    {(p) => (
                      <button class="al-chip" title={`${t(`alerts.ph.${p.name}`)} ${p.text ? t("alerts.phText") : t("alerts.phJson")}`} onClick={() => insert(p.name, p.text)}>
                        {`{{${p.name}}}`}
                      </button>
                    )}
                  </For>
                </div>
                <Show when={preview()}>
                  {(pv) => (
                    <Show when={"body" in pv()} fallback={<p class="al-webhook-err">{(pv() as { error: string }).error}</p>}>
                      <div class="al-preview">
                        <span>{t("alerts.previewTitle")}</span>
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
                <span>{t("alerts.headers")}</span>
              </div>
              <textarea
                class="input mono al-code"
                rows={2}
                spellcheck={false}
                placeholder="Authorization: Bearer …"
                value={headers()}
                onInput={(e) => setHeaders(e.currentTarget.value)}
                aria-label={t("alerts.headers")}
              />
              <small class="al-hint">{t("alerts.headersHint")}</small>
            </div>
          </Show>

          <label class="al-check">
            <Switch on={res()} onChange={setResolved} label={t("alerts.resolved")} />
            <span>{t("alerts.resolved")}</span>
          </label>
          <Show when={error()}>
            <p class="al-webhook-err">{error()}</p>
          </Show>
          <div class="al-actions">
            <Show when={hook()?.set}>
              <button class="btn btn-small" disabled={!!busy()} onClick={remove}>
                {t("alerts.removeEllipsis")}
              </button>
            </Show>
            <span class="toolbar-spacer" />
            <button class="btn btn-small" disabled={!!busy()} onClick={close}>
              {t("common.cancel")}
            </button>
            <button class="btn btn-small" disabled={!!busy() || invalid() || (!url().trim() && !hook()?.set)} onClick={test}>
              {busy() === "test" ? t("alerts.sending") : t("alerts.sendTest")}
            </button>
            <button class="btn btn-small btn-primary" disabled={!!busy() || invalid() || !changed()} onClick={save}>
              {busy() === "save" ? t("editor.saving") : t("common.save")}
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}
