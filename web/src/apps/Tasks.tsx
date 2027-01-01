// Scheduled Tasks: what the server runs on a schedule. The tasks made here are
// systemd timers, which keep a result and a log; cron jobs and the timers of
// the system's packages are listed beside them.
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { api, type Task, type TaskList } from "../api";
import { adminUnlocked, requestAdmin, withAdmin } from "../admin";
import JournalView from "../ui/journal";
import { errText, Switch } from "../ui/form";
import { rowKeys } from "../ui/focus";
import { Sidebar, SideItem, SideTitle, Toolbar } from "../ui/frame";
import { IconTmp, IconPlay, IconPlus, IconStack, IconStop, IconWarning } from "../ui/icons";
import { SearchField } from "../ui/searchfield";
import { SidePane } from "../ui/sidepane";
import { confirmAction, openMenu, toast, toastError, type MenuItem } from "../ui/overlays";
import { editMenu, useMenus } from "../wm/menus";
import { provideState, type WinState } from "../wm/store";
import { describe, describeTimer, otherZone, runAt } from "./schedule";
import TaskSheet from "./TaskSheet";
import { t } from "../i18n";

type View = "mine" | "system" | "failed";

const VIEWS: Record<View, string> = { mine: t("tasks.mine"), system: t("tasks.system"), failed: t("tasks.failed") };

const viewOf = (x: Task): View => (x.kind === "task" || x.crontab ? "mine" : "system");
const failed = (x: Task) => !!x.result && x.result !== "success" && x.result !== "stopped";
const nameOf = (x: Task) => x.name || x.command;
const tone = (x: Task) => (x.running ? "warn" : failed(x) ? "err" : x.result === "success" ? "ok" : "off");

function took(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 1) return t("tasks.underSecond");
  if (s < 120) return `${s} s`;
  return s < 7200 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
}

export default function Tasks(props: { win: WinState }) {
  const [data, setData] = createSignal<TaskList | null>(null);
  const [error, setError] = createSignal("");
  const restored = untrack(() => props.win.props.view as string | undefined);
  const [view, setView] = createSignal<View>(restored && restored in VIEWS ? (restored as View) : "mine");
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal<string | null>(null);
  const [tab, setTab] = createSignal<"logs" | "details">("logs");
  const [busy, setBusy] = createSignal(false);
  const [sheet, setSheet] = createSignal<{ task?: Task; convert?: boolean } | null>(null);
  let search: HTMLInputElement | undefined;

  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  async function load(): Promise<TaskList | null> {
    const mine = ++seq;
    clearTimeout(timer);
    let list: TaskList | null = null;
    try {
      list = await api.tasks();
      if (mine === seq) {
        setData(list);
        setError("");
      }
    } catch (e) {
      if (mine === seq) setError(errText(e));
    }
    if (mine === seq) timer = setTimeout(load, list?.tasks.some((x) => x.running) ? 2000 : 10_000);
    return list;
  }
  onSettled(() => () => {
    seq = -1;
    clearTimeout(timer);
  });
  // other accounts' crontabs come and go with administrative access
  createEffect(adminUnlocked, () => {
    load();
  });

  const task = createMemo(() => data()?.tasks.find((x) => x.id === selected()) ?? null);
  const open = (x: Task) => {
    setView(viewOf(x));
    setSelected(x.id);
  };

  createEffect(
    () => props.win.id,
    (id) => provideState(id, () => ({ view: view(), task: selected() ?? undefined }))
  );
  // opened from an alert
  let opened = "";
  createEffect(
    () => {
      const id = props.win.props.task as string | undefined;
      return { x: id ? data()?.tasks.find((x) => x.id === id) : undefined, asked: props.win.asked ?? 0 };
    },
    ({ x, asked }) => {
      // the list is read again now and then: opened once each time it's asked
      if (x && `${asked} ${x.id}` !== opened) {
        opened = `${asked} ${x.id}`;
        if (asked || !restored) {
          setQuery("");
          open(x);
        } else setSelected(x.id);
      }
    }
  );

  const inView = (x: Task, v: View) => (v === "failed" ? failed(x) : viewOf(x) === v);
  const count = (v: View) => (data()?.tasks ?? []).filter((x) => inView(x, v)).length || undefined;
  const visible = createMemo(() => {
    const q = query().trim().toLowerCase();
    const order = (x: Task) => (x.running ? 0 : x.enabled ? x.next ?? Infinity : Infinity);
    return (data()?.tasks ?? [])
      .filter((x) => inView(x, view()) && (!q || [x.name, x.command, x.user, x.id].some((s) => s.toLowerCase().includes(q))))
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (order(a) === order(b) ? nameOf(a).localeCompare(nameOf(b)) : order(a) - order(b)));
  });
  const groups = createMemo(() => {
    const timers = visible().filter((x) => x.kind !== "cron");
    const cron = visible().filter((x) => x.kind === "cron");
    return [
      { title: view() === "system" ? t("tasks.timers") : t("tasks.tasks"), list: timers },
      { title: t("tasks.cronJobs"), list: cron },
    ].filter((g) => g.list.length);
  });

  const zone = () => data()?.zone || "UTC";
  const scheduleText = (x: Task) => (x.schedule ? describe(x.schedule) : describeTimer((x.timers ?? "").split("\n")[0]));
  const rowText = (x: Task) => {
    if (!x.enabled) return t("tasks.off");
    if (x.running) return t("tasks.running");
    return x.next ? runAt(x.next, zone()) : scheduleText(x) || "—";
  };
  const resultText = (x: Task) =>
    x.result === "success" ? t("tasks.succeeded") : x.result === "stopped" ? t("tasks.stopped") : x.result === "exit-code" ? t("tasks.exitCode", { code: x.exitCode ?? 0 }) : t("tasks.failedWhy", { result: x.result ?? "" });

  async function act(x: Task, change: () => Promise<void>, done: string) {
    if (busy()) return;
    setBusy(true);
    try {
      if ((await withAdmin(() => change().then(() => true))) && done) toast(done);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
      await load();
    }
  }

  const cronChange = (x: Task, c: { delete?: boolean; enabled?: boolean }) =>
    api.changeCron({ account: x.crontab!, version: x.version!, line: x.line ?? 0, name: x.name, schedule: x.schedule!, command: x.command, enabled: x.enabled, ...c });
  const run = (x: Task) => act(x, () => api.taskAction(x.id, "run"), "");
  const stop = (x: Task) => act(x, () => api.taskAction(x.id, "stop"), t("tasks.stoppedDone", { name: nameOf(x) }));
  const toggle = (x: Task) =>
    act(x, () => (x.kind === "cron" ? cronChange(x, { enabled: !x.enabled }) : api.taskAction(x.id, x.enabled ? "off" : "on")), t(x.enabled ? "tasks.offDone" : "tasks.onDone", { name: nameOf(x) }));
  async function remove(x: Task) {
    if (!(await confirmAction(t("tasks.deleteTitle", { name: nameOf(x) }), x.kind === "cron" ? t("tasks.deleteCronText", { user: x.crontab! }) : t("tasks.deleteText"), t("common.delete"), true))) return;
    await act(x, () => (x.kind === "cron" ? cronChange(x, { delete: true }) : api.taskAction(x.id, "delete")), t("tasks.deleted", { name: nameOf(x) }));
  }

  const editable = (x: Task | null) => !!x && (x.kind === "task" || !!x.crontab);
  const actions = (x: Task | null): MenuItem[] => {
    const none = !x || busy();
    return [
      x?.running
        ? { label: t("tasks.stop"), disabled: none, action: () => x && stop(x) }
        : { label: t("tasks.runNow"), disabled: none || x?.kind === "cron", action: () => x && run(x) },
      { label: t(x?.enabled ?? true ? "tasks.turnOff" : "tasks.turnOn"), disabled: none || !x?.canToggle, action: () => x && toggle(x) },
      "separator",
      { label: t("tasks.edit"), disabled: none || !editable(x), action: () => x && setSheet({ task: x }) },
      { label: t("tasks.convert"), disabled: none || !x?.script || !data()?.systemd, action: () => x && setSheet({ task: x, convert: true }) },
      { label: t("tasks.delete"), danger: true, disabled: none || !editable(x), action: () => x && remove(x) },
    ];
  };

  useMenus(() => props.win, () => [
    { label: t("menus.file"), items: () => [{ label: t("tasks.new"), disabled: !data()?.systemd, action: () => setSheet({}) }] },
    editMenu(() => search?.focus()),
    {
      label: t("menus.view"),
      items: () => [
        ...(Object.keys(VIEWS) as View[]).map((v) => ({ label: VIEWS[v], checked: view() === v, action: () => setView(v) })),
        "separator",
        { label: t("apps.logs.name"), checked: tab() === "logs", disabled: !task()?.unit, action: () => setTab("logs") },
        { label: t("ctr.details"), checked: tab() === "details", disabled: !task(), action: () => setTab("details") },
        "separator",
        { label: t("files.refresh"), action: load },
      ],
    },
    { label: t("tasks.task"), items: () => actions(task()) },
  ]);

  async function saved(r: { id?: string; cron?: { schedule: string; command: string } }) {
    setSheet(null);
    const list = await load();
    const x = list?.tasks.find((y) => (r.id ? y.id === r.id : y.crontab && y.schedule === r.cron?.schedule && y.command === r.cron?.command));
    if (x) open(x);
  }

  return (
    <div class="services">
      <Sidebar
        app="tasks"
        foot={
          data() && !data()!.allCrontabs ? <button class="task-link" onClick={() => requestAdmin().catch(toastError)}>{t("tasks.showAll")}</button> : undefined
        }
      >
        <SideTitle>{t("tasks.tasks")}</SideTitle>
        <SideItem icon={<IconTmp size={16} />} label={VIEWS.mine} count={count("mine")} current={view() === "mine"} onClick={() => setView("mine")} />
        <SideItem icon={<IconStack size={16} />} label={VIEWS.system} count={count("system")} current={view() === "system"} onClick={() => setView("system")} />
        <SideItem icon={<IconWarning size={16} />} label={VIEWS.failed} count={count("failed")} alert={!!count("failed")} current={view() === "failed"} onClick={() => setView("failed")} />
      </Sidebar>

      <section class="app-main">
        <Toolbar title={VIEWS[view()]} subtitle={data() ? t("tasks.count", { count: visible().length }) : t("common.loading")}>
          <button class="btn btn-primary" disabled={!data()?.systemd} onClick={() => setSheet({})}>
            <IconPlus size={13} /> {t("tasks.new")}
          </button>
          <SearchField ref={(el) => (search = el)} value={query()} onInput={setQuery} placeholder={t("tasks.search")} />
        </Toolbar>
        <div class={["ctr-split", { "has-pane": !!task() }]}>
          <div class="ctr-list" onKeyDown={rowKeys}>
            <Show when={error()}>
              <div class="placeholder">{error()}</div>
            </Show>
            <Show when={data() && !visible().length}>
              <div class="placeholder">{query() ? t("tasks.noMatch") : view() === "failed" ? t("tasks.noFailed") : t("tasks.empty")}</div>
            </Show>
            <For each={groups()} keyed={(g) => g.title}>
              {(g) => (
                <section class="ctr-group">
                  <Show when={groups().length > 1}>
                    <h4 class="ctr-group-head plain">{g().title}</h4>
                  </Show>
                  <div class="upd-rows">
                    <For each={g().list} keyed={(x) => x.id}>
                      {(x) => (
                        <div
                          data-row
                          tabindex="0"
                          role="group"
                          aria-label={`${nameOf(x())}, ${rowText(x())}`}
                          class={["ctr-row", { selected: selected() === x().id }]}
                          onClick={() => setSelected(selected() === x().id ? null : x().id)}
                          onContextMenu={(e) => openMenu(e, actions(x()))}
                        >
                          <span class={["ctr-dot", tone(x())]} />
                          <span class="ctr-name">
                            <strong>{nameOf(x())}</strong>
                            <span class="svc-desc">{scheduleText(x()) || "—"}</span>
                          </span>
                          <Show when={x().user !== data()?.me}>
                            <span class="badge">{x().user}</span>
                          </Show>
                          <span class="ctr-status muted">{rowText(x())}</span>
                          <span class="ctr-acts" onClick={(e) => e.stopPropagation()}>
                            <Show when={x().kind !== "cron"}>
                              <Show
                                when={x().running}
                                fallback={
                                  <button class="icon-btn" title={t("tasks.runNow")} disabled={busy()} onClick={() => run(x())}>
                                    <IconPlay size={13} />
                                  </button>
                                }
                              >
                                <button class="icon-btn" title={t("tasks.stop")} disabled={busy()} onClick={() => stop(x())}>
                                  <IconStop size={13} />
                                </button>
                              </Show>
                            </Show>
                            <button class="icon-btn" title={t("users.more")} onClick={(e) => openMenu(e, actions(x()))}>
                              ⋯
                            </button>
                          </span>
                        </div>
                      )}
                    </For>
                  </div>
                </section>
              )}
            </For>
          </div>
          <Show when={task()}>
            {(x) => (
              <SidePane widthKey="tasks.paneWidth" class="svc-pane" label={nameOf(x())}>
                <header class="ctr-pane-head">
                  <span class={["ctr-dot", tone(x())]} />
                  <div class="ctr-pane-title">
                    <h3>{nameOf(x())}</h3>
                    <p class="muted">{[x().running ? t("tasks.running") : failed(x()) ? t("services.failed") : x().result ? resultText(x()) : "", scheduleText(x())].filter(Boolean).join(" · ")}</p>
                  </div>
                  <button class="icon-btn" title={t("common.close")} onClick={() => setSelected(null)}>
                    ✕
                  </button>
                </header>
                <div class="ctr-pane-acts">
                  <Show when={x().kind !== "cron"}>
                    <Show
                      when={x().running}
                      fallback={<button class="btn btn-small" disabled={busy()} onClick={() => run(x())}>{t("tasks.runNow")}</button>}
                    >
                      <button class="btn btn-small" disabled={busy()} onClick={() => stop(x())}>{t("tasks.stop")}</button>
                    </Show>
                  </Show>
                  <Show when={editable(x())}>
                    <button class="btn btn-small" disabled={busy()} onClick={() => setSheet({ task: x() })}>{t("tasks.edit")}</button>
                    <button class="btn btn-small ctr-remove" disabled={busy()} onClick={() => remove(x())}>{t("tasks.delete")}</button>
                  </Show>
                  <Show when={x().canToggle}>
                    <label class="boot-toggle svc-boot">
                      <span>{t("tasks.on")}</span>
                      <Switch on={x().enabled} disabled={busy()} label={t("tasks.on")} onChange={() => toggle(x())} />
                    </label>
                  </Show>
                </div>
                <Show when={failed(x())}>
                  <div class="banner banner-err">
                    <IconWarning size={15} />
                    <span>{t("tasks.failedText", { reason: resultText(x()) })}</span>
                  </div>
                </Show>
                <Show when={x().script && data()?.systemd}>
                  <div class="banner">
                    <span>{t("tasks.convertText")}</span>
                    <button class="btn btn-small" disabled={busy()} onClick={() => setSheet({ task: x(), convert: true })}>{t("tasks.convert")}</button>
                  </div>
                </Show>
                <Show when={x().unit}>
                  <div class="ctr-pane-tabs">
                    <div class="segmented segmented-text">
                      <button class={{ on: tab() === "logs" }} aria-pressed={tab() === "logs" ? "true" : "false"} onClick={() => setTab("logs")}>{t("apps.logs.name")}</button>
                      <button class={{ on: tab() === "details" }} aria-pressed={tab() === "details" ? "true" : "false"} onClick={() => setTab("details")}>{t("ctr.details")}</button>
                    </div>
                  </div>
                </Show>
                <Show
                  when={tab() === "logs" && x().unit}
                  fallback={
                    <div class="ctr-details">
                      <section>
                        <div class="ctr-kv">
                          <span class="muted">{t("tasks.schedule")}</span>
                          <span class="task-lines">
                            {x().schedule ? describe(x().schedule!) : x().timers?.split("\n").map(describeTimer).join("\n") || "—"}
                            <Show when={otherZone(zone())}>{(z) => <span class="muted"> · {t("tasks.serverTime", { zone: z() })}</span>}</Show>
                          </span>
                        </div>
                        <Show when={x().enabled && x().next}>
                          <div class="ctr-kv">
                            <span class="muted">{t("tasks.next")}</span>
                            <span>{runAt(x().next!, zone())}</span>
                          </div>
                        </Show>
                        <Show when={x().last}>
                          <div class="ctr-kv">
                            <span class="muted">{t("tasks.last")}</span>
                            <span>
                              {runAt(x().last!, zone())}
                              <Show when={x().finished}>
                                <span class="muted"> · {took(x().finished! - x().last!)}</span>
                              </Show>
                            </span>
                          </div>
                        </Show>
                        <div class="ctr-kv">
                          <span class="muted">{t("services.runsAs")}</span>
                          <span>{x().user}</span>
                        </div>
                        <Show when={x().crontab || x().file}>
                          <div class="ctr-kv">
                            <span class="muted">{t("tasks.where")}</span>
                            <span>{x().crontab ? t("tasks.crontabOf", { user: x().crontab! }) : x().file}</span>
                          </div>
                        </Show>
                        <div class="ctr-kv">
                          <span class="muted">{t("tasks.command")}</span>
                          <code class="task-lines">{x().command || "—"}</code>
                        </div>
                      </section>
                    </div>
                  }
                >
                  <div class="svc-log">
                    <For each={[x().unit!]} keyed={(n) => n}>
                      {(n) => <JournalView unit={n()} compact lines={150} />}
                    </For>
                  </div>
                </Show>
              </SidePane>
            )}
          </Show>
        </div>
      </section>

      <Show when={sheet()}>
        {(s) => <TaskSheet task={s().task} convert={s().convert} me={data()?.me ?? ""} zone={zone()} onClose={() => setSheet(null)} onDone={saved} />}
      </Show>
    </div>
  );
}
