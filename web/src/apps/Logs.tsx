// Logs: the system journal, and who signed in and what was done with
// administrative access (Desktop Ultra's audit trail and sshd's journal).
import { createEffect, createMemo, createSignal, For, Match, Show, Switch, untrack } from "solid-js";
import { api, type AuditEntry, type SSHReport } from "../api";
import { adminUnlocked, requestAdmin } from "../admin";
import JournalView, { type JournalMenus } from "../ui/journal";
import { Sidebar, SideItem, SideTitle, Toolbar } from "../ui/frame";
import { IconKey, IconLock, IconLogs, IconRefresh, IconSearch, IconShield } from "../ui/icons";
import type { MenuItem } from "../ui/overlays";
import { editMenu, useMenus } from "../wm/menus";
import type { WinState } from "../wm/store";
import { launch } from "./registry";
import { hasText, locale, t } from "../i18n";

type View = "journal" | "signins" | "actions";

const VIEWS: { id: View; label: string }[] = [
  { id: "journal", label: t("logs.journal") },
  { id: "signins", label: t("logs.signins") },
  { id: "actions", label: t("logs.actions") },
];

const timeFmt = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", hour12: false });
const dayFmt = new Intl.DateTimeFormat(locale(), { weekday: "long", month: "long", day: "numeric" });
const shortFmt = new Intl.DateTimeFormat(locale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

function dayLabel(ms: number) {
  const d = new Date(ms);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return t("time.today");
  if (d.toDateString() === yesterday.toDateString()) return t("time.yesterday");
  return dayFmt.format(d);
}

/** consecutive items of the same day, newest first */
function byDay<T extends { time: number }>(list: T[]): { day: string; items: T[] }[] {
  const out: { day: string; items: T[] }[] = [];
  for (const it of list) {
    const day = dayLabel(it.time);
    if (out.at(-1)?.day !== day) out.push({ day, items: [] });
    out.at(-1)!.items.push(it);
  }
  return out;
}

const METHODS: Record<string, string> = {
  publickey: t("logs.sshKey"),
  password: t("logs.password"),
  "keyboard-interactive/pam": t("logs.password"),
  passkey: t("logs.passkey"),
  "sign-in link": t("logs.signinLink"),
};

// the server keeps each action in English, with a code and values to say
// it again here; entries from before 0.5 only have the English
function actionText(e: AuditEntry): string {
  if (e.kind === "unlock") return t("logs.unlocked");
  const a = { ...e.args };
  let key = "auditAction." + e.code;
  if (!e.code || !hasText(key)) return e.action ?? "";
  const list = (v: unknown) => (Array.isArray(v) && v.length ? new Intl.ListFormat(locale()).format(v.map(String)) : t("auditAction.none"));
  for (const k of ["packages", "members", "groups"]) if (k in a) a[k] = list(a[k]);
  if (e.code === "user_changed") {
    const changed = (e.args?.changed as string[] | undefined) ?? [];
    if (!changed.length) key += "Bare";
    else a.changes = new Intl.ListFormat(locale()).format(changed.map((c) => t(`auditAction.changed.${c}`, a as Record<string, string | number>)));
  }
  if (e.code.startsWith("firewall_") && "from" in a && !a.from) a.from = t("auditAction.anywhere");
  if (("host" in a && !a.host) || ("name" in a && !a.name && e.code === "signal")) key += "Bare";
  return t(key, a as Record<string, string | number>);
}

export default function Logs(props: { win: WinState }) {
  const [view, setView] = createSignal<View>("journal");
  const [query, setQuery] = createSignal("");
  const [refused, setRefused] = createSignal(false);
  const [audit, setAudit] = createSignal<AuditEntry[] | null>(null);
  const [ssh, setSsh] = createSignal<SSHReport | null>(null);
  const [sshError, setSshError] = createSignal("");
  const [error, setError] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  let search: HTMLInputElement | undefined;
  // read when a menu opens, not during rendering
  let journalMenus: JournalMenus | null = null;

  async function load() {
    if (!untrack(adminUnlocked)) return;
    setLoading(true);
    setError("");
    const [a, s] = await Promise.allSettled([api.auditLog(), api.sshLogins()]);
    if (a.status === "fulfilled") setAudit(a.value);
    else setError(a.reason instanceof Error ? a.reason.message : String(a.reason));
    if (s.status === "fulfilled") {
      setSsh(s.value);
      setSshError("");
    } else setSshError(s.reason instanceof Error ? s.reason.message : String(s.reason));
    setLoading(false);
  }

  createEffect(
    () => view() !== "journal" && adminUnlocked(),
    (on) => {
      if (on) load();
    }
  );

  const match = (...parts: (string | undefined)[]) => {
    const q = query().trim().toLowerCase();
    return !q || parts.some((p) => p?.toLowerCase().includes(q));
  };

  const signins = createMemo(() => {
    const list: Row[] = [];
    for (const e of audit() ?? []) {
      if (e.kind === "signin") list.push({ time: e.time, user: e.user ?? "", from: e.from ?? "", via: "Desktop Ultra", method: e.method ?? "" });
    }
    for (const l of ssh()?.logins ?? []) list.push({ time: l.time, user: l.user, from: l.from, via: "SSH", method: l.method });
    return list.sort((a, b) => b.time - a.time).filter((r) => match(r.user, r.from, r.via));
  });

  const failures = createMemo(() => {
    const by = new Map<string, Refused>();
    const add = (from: string, count: number, last: number, users: string[], via: string) => {
      const key = from || "unknown";
      const r = by.get(key) ?? { from: key, count: 0, last: 0, users: [], via: [] };
      r.count += count;
      r.last = Math.max(r.last, last);
      for (const u of users) if (u && !r.users.includes(u) && r.users.length < 6) r.users.push(u);
      if (!r.via.includes(via)) r.via.push(via);
      by.set(key, r);
    };
    for (const e of audit() ?? []) if (e.kind === "signin-failed") add(e.from ?? "", 1, e.time, e.user ? [e.user] : [], "Desktop Ultra");
    for (const f of ssh()?.failures ?? []) add(f.from, f.count, f.last, f.users, "SSH");
    return [...by.values()].sort((a, b) => b.count - a.count || b.last - a.last).filter((r) => match(r.from, ...r.users));
  });

  const refusedTotal = () => (ssh()?.failed ?? 0) + (audit() ?? []).filter((e) => e.kind === "signin-failed").length;

  const actions = createMemo(() =>
    (audit() ?? []).filter((e) => (e.kind === "action" || e.kind === "unlock") && match(e.user, actionText(e), e.error))
  );
  const actionsFailed = createMemo(() => (audit() ?? []).filter((e) => e.kind === "action" && e.error).length);

  useMenus(
    () => props.win,
    () => [
      { label: t("menus.file"), items: () => [{ label: t("logs.newWindow"), action: () => launch("logs") }] },
      editMenu(() => (view() === "journal" ? journalMenus?.find() : search?.focus())),
      {
        label: t("menus.view"),
        items: (): MenuItem[] => [
          ...VIEWS.map((v) => ({ label: v.label, checked: view() === v.id, action: () => setView(v.id) })),
          "separator",
          ...(view() === "journal"
            ? (journalMenus?.view() ?? [])
            : view() === "signins"
              ? [
                  { label: t("logs.accepted"), checked: !refused(), action: () => setRefused(false) },
                  { label: t("logs.refused"), checked: refused(), action: () => setRefused(true) },
                  "separator" as const,
                  { label: t("files.refresh"), action: load },
                ]
              : [{ label: t("files.refresh"), action: load }]),
        ],
      },
    ]
  );

  const unlock = () => requestAdmin().then((ok) => void (ok && load()));

  const tools = () => (
    <>
      <Show when={view() === "signins"}>
        <div class="segmented segmented-text">
          <button class={{ on: !refused() }} aria-pressed={!refused() ? "true" : "false"} onClick={() => setRefused(false)}>
            {t("logs.accepted")}
          </button>
          <button class={{ on: refused() }} aria-pressed={refused() ? "true" : "false"} onClick={() => setRefused(true)}>
            {t("logs.refused")}
          </button>
        </div>
      </Show>
      <button class="btn btn-small" title={t("files.refresh")} disabled={loading() || !adminUnlocked()} onClick={load}>
        <IconRefresh size={13} />
      </button>
      <label class="search-field">
        <IconSearch size={13} />
        <input
          ref={search}
          data-bwignore="true"
          data-1p-ignore="true"
          data-lpignore="true"
          placeholder={view() === "signins" ? t("logs.accountOrAddress") : t("logs.accountOrAction")}
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          spellcheck={false}
        />
      </label>
    </>
  );

  return (
    <div class="services logs-app">
      <Sidebar app="logs">
        <SideTitle>{t("apps.logs.name")}</SideTitle>
        <SideItem icon={<IconLogs size={16} />} label={t("logs.journal")} current={view() === "journal"} onClick={() => setView("journal")} />
        <SideTitle>{t("logs.security")}</SideTitle>
        <SideItem
          icon={<IconKey size={16} />}
          label={t("logs.signins")}
          current={view() === "signins"}
          count={audit() || ssh() ? signins().length || undefined : undefined}
          onClick={() => setView("signins")}
        />
        <SideItem
          icon={<IconShield size={16} />}
          label={t("logs.actions")}
          current={view() === "actions"}
          count={actionsFailed() || undefined}
          alert={actionsFailed() > 0}
          title={actionsFailed() ? t("logs.failedCount", { count: actionsFailed() }) : undefined}
          onClick={() => setView("actions")}
        />
      </Sidebar>
      <section class="app-main">
        <Switch>
          <Match when={view() === "journal"}>
            <Toolbar title={t("logs.journal")} subtitle={t("logs.journalHint")} />
            <JournalView lines={500} onMenus={(m) => (journalMenus = m)} />
          </Match>
          <Match when={view() === "signins"}>
            <Toolbar
              title={t("logs.signins")}
              subtitle={
                refused()
                  ? t("logs.refusedIn", { n: refusedTotal(), count: ssh()?.days ?? 30 })
                  : t("logs.overSsh", { count: ssh()?.days ?? 30 })
              }
            >
              {tools()}
            </Toolbar>
            <Locked unlock={unlock}>
              <Show when={sshError()}>
                <p class="sec-note">SSH sign-ins can't be read: {sshError()}</p>
              </Show>
              <Show
                when={refused()}
                fallback={
                  <Show when={signins().length} fallback={<Empty loading={loading()} text={query() ? t("logs.noSigninMatch") : t("logs.noSignins")} />}>
                    <div class="sec-list">
                      <For each={byDay(signins())}>
                        {(g) => (
                          <>
                            <div class="sec-day">{g.day}</div>
                            <For each={g.items}>
                              {(r) => (
                                <div class="sec-row sec-signin">
                                  <span class="sec-time">{timeFmt.format(r.time)}</span>
                                  <span class="sec-user">{r.user}</span>
                                  <code class="sec-from">{r.from}</code>
                                  <span class="sec-via">
                                    <span class={["sec-tag", { ssh: r.via === "SSH" }]}>{r.via}</span>
                                    {METHODS[r.method] ?? r.method}
                                  </span>
                                </div>
                              )}
                            </For>
                          </>
                        )}
                      </For>
                    </div>
                  </Show>
                }
              >
                <Show when={failures().length} fallback={<Empty loading={loading()} text={query() ? t("logs.noAddressMatch") : t("logs.noRefused")} />}>
                  <div class="sec-list">
                    <div class="sec-row sec-refused sec-head">
                      <span>{t("logs.address")}</span>
                      <span class="num">{t("logs.attempts")}</span>
                      <span>{t("logs.last")}</span>
                      <span>{t("logs.accountsTried")}</span>
                      <span>{t("logs.over")}</span>
                    </div>
                    <For each={failures()}>
                      {(r) => (
                        <div class="sec-row sec-refused">
                          <code class="sec-from">{r.from}</code>
                          <span class="num">{r.count.toLocaleString(locale())}</span>
                          <span class="sec-time">{shortFmt.format(r.last)}</span>
                          <span class="sec-users" title={r.users.join(", ")}>
                            {r.users.join(", ") || <span class="muted">—</span>}
                          </span>
                          <span class="sec-via">
                            <For each={r.via}>{(v) => <span class={["sec-tag", { ssh: v === "SSH" }]}>{v}</span>}</For>
                          </span>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </Show>
            </Locked>
          </Match>
          <Match when={view() === "actions"}>
            <Toolbar title={t("logs.actions")} subtitle={t("logs.actionsHint")}>
              {tools()}
            </Toolbar>
            <Locked unlock={unlock}>
              <Show when={error()}>
                <p class="sec-note err">{error()}</p>
              </Show>
              <Show when={actions().length} fallback={<Empty loading={loading()} text={query() ? t("logs.noActionMatch") : t("logs.noActions")} />}>
                <div class="sec-list">
                  <For each={byDay(actions())}>
                    {(g) => (
                      <>
                        <div class="sec-day">{g.day}</div>
                        <For each={g.items}>
                          {(e) => (
                            <div class={["sec-row sec-action", { unlock: e.kind === "unlock", failed: !!e.error }]}>
                              <span class="sec-time">{timeFmt.format(e.time)}</span>
                              <span class="sec-user">{e.user}</span>
                              <span class="sec-what">
                                <span>{actionText(e)}</span>
                                <Show when={e.error}>
                                  <small>{t("logs.actionFailed", { error: e.error ?? "" })}</small>
                                </Show>
                              </span>
                            </div>
                          )}
                        </For>
                      </>
                    )}
                  </For>
                </div>
              </Show>
              <p class="sec-note">
                {t("logs.keptNote")}
              </p>
            </Locked>
          </Match>
        </Switch>
      </section>
    </div>
  );
}

interface Row {
  time: number;
  user: string;
  from: string;
  via: string;
  method: string;
}

interface Refused {
  from: string;
  count: number;
  last: number;
  users: string[];
  via: string[];
}

function Locked(props: { unlock: () => void; children: any }) {
  return (
    <Show
      when={adminUnlocked()}
      fallback={
        <div class="placeholder">
          <IconLock size={22} />
          <span>{t("logs.lockedText")}</span>
          <button class="btn btn-primary" onClick={props.unlock}>
            {t("logs.unlock")}
          </button>
        </div>
      }
    >
      {props.children}
    </Show>
  );
}

function Empty(props: { loading: boolean; text: string }) {
  return <div class="placeholder">{props.loading ? t("common.loading") : props.text}</div>;
}
