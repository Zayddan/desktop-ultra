// Journal viewer shared by Logs and Services: filters, live follow, and a
// banner when only the user's own entries are visible.
import { createEffect, createSignal, For, onSettled, Show } from "solid-js";
import { api, type JournalEntry, type JournalQuery } from "../api";
import { adminUnlocked, requestAdmin } from "../admin";
import { IconFollow, IconLock, IconSearch } from "./icons";
import { toastError, type MenuItem } from "./overlays";
import { locale, t } from "../i18n";

export const PRIORITIES = [
  { value: -1, label: t("journal.allLevels") },
  { value: 3, label: t("journal.errors") },
  { value: 4, label: t("journal.warnings") },
  { value: 5, label: t("journal.notices") },
  { value: 6, label: t("journal.info") },
];

export const RANGES = [
  { value: "boot", label: t("journal.boot") },
  { value: "-1h", label: t("journal.hour") },
  { value: "today", label: t("journal.today") },
  { value: "-2d", label: t("journal.twoDays") },
  { value: "", label: t("journal.all") },
];

const MAX = 2000;
const timeFmt = new Intl.DateTimeFormat(locale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

export function priorityClass(p: number) {
  return p <= 3 ? "p-err" : p === 4 ? "p-warn" : p === 5 ? "p-notice" : p >= 7 ? "p-debug" : "p-info";
}

export interface JournalMenus {
  find: () => void;
  view: () => MenuItem[];
}

interface Filters {
  unit: string;
  priority: number;
  range: string;
  grep: string;
  admin: boolean;
}

export default function JournalView(props: {
  /** fixed unit (Services); otherwise the user can type one */
  unit?: string;
  compact?: boolean;
  lines?: number;
  /** the Logs window: its View and Find items, for the window's menus */
  onMenus?: (m: JournalMenus) => void;
}) {
  const [unitInput, setUnitInput] = createSignal("");
  const [priority, setPriority] = createSignal(-1);
  const [range, setRange] = createSignal<string>(() => (props.compact ? "" : "boot"));
  const [grepInput, setGrepInput] = createSignal("");
  const [grep, setGrep] = createSignal("");
  const [follow, setFollow] = createSignal(true);
  const [entries, setEntries] = createSignal<JournalEntry[]>([]);
  const [limited, setLimited] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal("");
  let scroller: HTMLDivElement | undefined;
  let cursor = "";
  let current: Filters | null = null;
  let seq = 0;
  let grepTimer = 0;

  const query = (f: Filters): JournalQuery => ({
    unit: f.unit || undefined,
    priority: f.priority,
    since: f.range === "boot" ? undefined : f.range || undefined,
    boot: f.range === "boot",
    grep: f.grep || undefined,
    lines: props.lines ?? 400,
  });

  const atBottom = () => !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
  const toBottom = () => queueMicrotask(() => requestAnimationFrame(() => scroller && (scroller.scrollTop = scroller.scrollHeight)));

  async function load(f: Filters) {
    current = f;
    const mine = ++seq;
    setLoading(true);
    try {
      const r = await api.journal(query(f));
      if (mine !== seq) return;
      cursor = r.cursor;
      setEntries(r.entries);
      setLimited(r.limited);
      setError("");
      toBottom();
    } catch (e) {
      if (mine !== seq) return;
      setEntries([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mine === seq) setLoading(false);
    }
  }

  async function poll() {
    const f = current;
    if (!f || loading()) return;
    const mine = seq;
    try {
      const r = await api.journal(cursor ? { ...query(f), cursor } : query(f));
      if (mine !== seq || !r.entries.length) {
        if (mine === seq) cursor = r.cursor || cursor;
        return;
      }
      const stick = atBottom();
      cursor = r.cursor;
      setEntries((old) => {
        const all = old.concat(r.entries);
        return all.length > MAX ? all.slice(all.length - MAX) : all;
      });
      if (stick) toBottom();
    } catch {}
  }

  // reload whenever a filter (or the visibility granted by admin access) changes
  createEffect(
    () => ({
      unit: props.unit ?? normalizeUnit(unitInput()),
      priority: priority(),
      range: range(),
      grep: grep(),
      admin: adminUnlocked(),
    }),
    (f) => {
      load(f);
    }
  );

  onSettled(() => {
    const t = setInterval(() => follow() && poll(), 2000);
    return () => {
      clearInterval(t);
      clearTimeout(grepTimer);
    };
  });

  let filterEl: HTMLInputElement | undefined;
  props.onMenus?.({
    find: () => filterEl?.focus(),
    view: () => [
      { label: t("journal.level"), submenu: PRIORITIES.map((p) => ({ label: p.label, checked: priority() === p.value, action: () => setPriority(p.value) })) },
      { label: t("journal.time"), submenu: RANGES.map((r) => ({ label: r.label, checked: range() === r.value, action: () => setRange(r.value) })) },
      "separator",
      { label: t("journal.followNew"), checked: follow(), action: () => (setFollow((v) => !v), toBottom()) },
      { label: t("journal.jumpLatest"), action: toBottom },
    ],
  });

  async function unlock() {
    try {
      await requestAdmin();
    } catch (e) {
      toastError(e);
    }
  }

  return (
    <div class={["journal", { compact: !!props.compact }]}>
      <div class="journal-bar">
        <Show when={!props.unit}>
          <input data-bwignore="true" data-1p-ignore="true" data-lpignore="true"
            class="input journal-unit"
            placeholder={t("journal.unit")}
            value={unitInput()}
            onChange={(e) => setUnitInput(e.currentTarget.value.trim())}
            onKeyDown={(e) => e.key === "Enter" && setUnitInput(e.currentTarget.value.trim())}
            spellcheck={false}
          />
        </Show>
        <select class="select" aria-label={t("journal.level")} value={String(priority())} onChange={(e) => setPriority(Number(e.currentTarget.value))}>
          <For each={PRIORITIES}>{(p) => <option value={String(p.value)}>{p.label}</option>}</For>
        </select>
        <select class="select" aria-label={t("journal.period")} value={range()} onChange={(e) => setRange(e.currentTarget.value)}>
          <For each={RANGES}>{(r) => <option value={r.value}>{r.label}</option>}</For>
        </select>
        <label class="search-field journal-search">
          <IconSearch size={13} />
          <input ref={filterEl} data-bwignore="true" data-1p-ignore="true" data-lpignore="true"
            placeholder={t("journal.filter")}
            value={grepInput()}
            onInput={(e) => {
              const v = e.currentTarget.value;
              setGrepInput(v);
              clearTimeout(grepTimer);
              grepTimer = window.setTimeout(() => setGrep(v.trim()), 350);
            }}
            spellcheck={false}
          />
        </label>
        <span class="toolbar-spacer" />
        <button
          class={["seg", "seg-icon", { on: follow() }]}
          onClick={() => {
            setFollow((v) => !v);
            toBottom();
          }}
          title={t("journal.followTitle")}
        >
          <IconFollow size={14} />
          <span>{t("journal.follow")}</span>
        </button>
      </div>
      <Show when={limited() && !adminUnlocked()}>
        <div class="banner">
          <IconLock size={15} />
          <span>{t("journal.ownOnly")}</span>
          <button class="btn btn-small btn-primary" onClick={unlock}>
            {t("journal.unlock")}
          </button>
        </div>
      </Show>
      <div class="journal-list" ref={scroller} tabindex="0" role="group" aria-label={t("journal.entries")}>
        <Show when={error()}>
          <div class="placeholder">{error()}</div>
        </Show>
        <Show when={!error() && !loading() && !entries().length}>
          <div class="placeholder">{t("journal.none")}</div>
        </Show>
        <For each={entries()} keyed={(e) => e.cursor}>
          {(e) => (
            <div class={["jrow", priorityClass(e().priority)]}>
              <span class="jtime">{timeFmt.format(e().time)}</span>
              <Show when={!props.unit}>
                <span class="jident" title={e().unit || ""}>
                  {e().ident}
                  <Show when={e().pid}>
                    <span class="muted">[{e().pid}]</span>
                  </Show>
                </span>
              </Show>
              <span class="jmsg">{e().message}</span>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

/** "nginx" → "nginx.service" (the server only accepts full unit names). */
export function normalizeUnit(u: string) {
  if (!u) return "";
  return /\.(service|socket|timer|target|path|mount)$/.test(u) ? u : `${u}.service`;
}
