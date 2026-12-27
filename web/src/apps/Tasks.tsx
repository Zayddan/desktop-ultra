// Scheduled Tasks: what the server runs on a schedule. The tasks made here are
// systemd timers, which keep a result and a log; cron jobs and the timers of
// the system's packages are listed beside them.
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, type Task, type TaskList } from "../api";
import { adminUnlocked, requestAdmin, withAdmin } from "../admin";
import JournalView from "../ui/journal";
import { errText, Switch } from "../ui/form";
import { Sidebar, SideTitle, Toolbar } from "../ui/frame";
import { IconPlay, IconPlus, IconSearch, IconStop, IconWarning } from "../ui/icons";
import { confirmAction, openMenu, toast, toastError, type MenuItem } from "../ui/overlays";
import { editMenu, useMenus } from "../wm/menus";
import type { WinState } from "../wm/store";
import { describe, describeTimer, otherZone, runAt } from "./schedule";
import TaskSheet from "./TaskSheet";
import { t } from "../i18n";

type View = "mine" | "system";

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
  const [view, setView] = createSignal<View>("mine");
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal<string | null>(null);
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
        open(x);
      }
    }
  );

  const visible = createMemo(() => {
    const q = query().trim().toLowerCase();
    const order = (x: Task) => (x.running ? 0 : x.enabled ? x.next ?? Infinity : Infinity);
    return (data()?.tasks ?? [])
      .filter((x) => viewOf(x) === view() && (!q || [x.name, x.command, x.user, x.id].some((s) => s.toLowerCase().includes(q))))
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (order(a) === order(b) ? nameOf(a).localeCompare(nameOf(b)) : order(a) - order(b)));
  });
  const groups = createMemo(() => {
    const timers = visible().filter((x) => x.kind !== "cron");
    const cron = visible().filter((x) => x.kind === "cron");
    return [
      { title: view() === "mine" ? t("tasks.tasks") : t("tasks.timers"), list: timers },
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
        { label: t("tasks.mine"), checked: view() === "mine", action: () => setView("mine") },
        { label: t("tasks.system"), checked: view() === "system", action: () => setView("system") },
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
        class="svc-side"
        top={
          <>
            <label class="search-field svc-search" data-no-drag>
              <IconSearch size={13} />
              <input ref={search} data-bwignore="true" data-1p-ignore="true" data-lpignore="true" placeholder={t("tasks.search")} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} spellcheck={false} />
            </label>
            <div class="segmented segmented-text">
              <button class={{ on: view() === "mine" }} aria-pressed={view() === "mine" ? "true" : "false"} onClick={() => setView("mine")}>{t("tasks.mine")}</button>
              <button class={{ on: view() === "system" }} aria-pressed={view() === "system" ? "true" : "false"} onClick={() => setView("system")}>{t("tasks.system")}</button>
            </div>
          </>
        }
        foot={
          <>
            <Show when={data() && !data()!.allCrontabs && view() === "mine"}>
              <button class="task-link" onClick={() => requestAdmin().catch(toastError)}>{t("tasks.showAll")}</button>
            </Show>
            <button class="btn btn-small" disabled={!data()?.systemd} onClick={() => setSheet({})}>
              <IconPlus size={12} /> {t("tasks.new")}
            </button>
          </>
        }
      >
        <Show when={error()}>
          <div class="placeholder">{error()}</div>
        </Show>
        <For each={groups()} keyed={(g) => g.title}>
          {(g) => (
            <>
              <SideTitle>{g().title}</SideTitle>
              <For each={g().list} keyed={(x) => x.id}>
                {(x) => (
                  <button
                    class={["svc-row", { selected: selected() === x().id }]}
                    aria-current={selected() === x().id ? "true" : undefined}
                    onClick={() => setSelected(x().id)}
                    onContextMenu={(e) => {
                      setSelected(x().id);
                      openMenu(e, actions(x()));
                    }}
                  >
                    <span class={["dot", tone(x())]} />
                    <span class="svc-text">
                      <span class="svc-name">{nameOf(x())}</span>
                      <span class="svc-desc">{rowText(x())}</span>
                    </span>
                    <Show when={x().user !== data()?.me}>
                      <span class="badge">{x().user}</span>
                    </Show>
                  </button>
                )}
              </For>
            </>
          )}
        </For>
        <Show when={data() && query() && !visible().length}>
          <div class="placeholder">{t("tasks.noMatch")}</div>
        </Show>
      </Sidebar>

      <section class="svc-main app-main">
        <Show
          when={task()}
          fallback={
            <>
              <Toolbar title="" />
              <Show when={data()}>
                <div class="placeholder task-empty">
                  <Show when={view() === "mine" && !query() && !visible().length} fallback={<p>{t("tasks.selectHint")}</p>}>
                    <p>{t("tasks.empty")}</p>
                    <button class="btn btn-primary" disabled={!data()?.systemd} onClick={() => setSheet({})}>{t("tasks.new")}</button>
                  </Show>
                </div>
              </Show>
            </>
          }
        >
          {(x) => (
            <>
              <Toolbar title={nameOf(x())} subtitle={scheduleText(x())}>
                <Show when={x().running || x().result}>
                  <span class={["pill", tone(x())]}>
                    <span class={["dot", tone(x())]} />
                    {x().running ? t("tasks.running") : failed(x()) ? t("services.failed") : resultText(x())}
                  </span>
                </Show>
                <Show when={x().kind !== "cron"}>
                  <Show
                    when={x().running}
                    fallback={
                      <button class="btn btn-primary" disabled={busy()} onClick={() => run(x())}>
                        <IconPlay size={13} /> {t("tasks.runNow")}
                      </button>
                    }
                  >
                    <button class="btn" disabled={busy()} onClick={() => stop(x())}>
                      <IconStop size={12} /> {t("tasks.stop")}
                    </button>
                  </Show>
                </Show>
              </Toolbar>

              <div class="svc-actions">
                <Show when={editable(x())}>
                  <button class="btn btn-small" disabled={busy()} onClick={() => setSheet({ task: x() })}>{t("tasks.edit")}</button>
                  <button class="btn btn-small" disabled={busy()} onClick={() => remove(x())}>{t("tasks.delete")}</button>
                </Show>
                <span class="toolbar-spacer" />
                <Show when={x().canToggle}>
                  <label class="boot-toggle">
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

              <div class="svc-overview">
                <dl class="kv">
                  <dt>{t("tasks.schedule")}</dt>
                  <dd class="task-lines">{x().schedule ? describe(x().schedule!) : x().timers?.split("\n").map(describeTimer).join("\n") || "—"}
                    <Show when={otherZone(zone())}>{(z) => <span class="muted"> · {t("tasks.serverTime", { zone: z() })}</span>}</Show>
                  </dd>
                  <Show when={x().enabled && x().next}>
                    <dt>{t("tasks.next")}</dt>
                    <dd>{runAt(x().next!, zone())}</dd>
                  </Show>
                  <Show when={x().last}>
                    <dt>{t("tasks.last")}</dt>
                    <dd>
                      {runAt(x().last!, zone())}
                      <Show when={x().finished}>
                        <span class="muted"> · {took(x().finished! - x().last!)}</span>
                      </Show>
                    </dd>
                  </Show>
                  <dt>{t("services.runsAs")}</dt>
                  <dd>{x().user}</dd>
                  <Show when={x().crontab || x().file}>
                    <dt>{t("tasks.where")}</dt>
                    <dd>{x().crontab ? t("tasks.crontabOf", { user: x().crontab! }) : x().file}</dd>
                  </Show>
                  <dt>{t("tasks.command")}</dt>
                  <dd class="task-lines mono">{x().command || "—"}</dd>
                </dl>
                <Show when={x().unit}>
                  <div class="svc-log">
                    <div class="svc-log-title">{t("services.log")}</div>
                    <For each={[x().unit!]} keyed={(n) => n}>
                      {(n) => <JournalView unit={n()} compact lines={150} />}
                    </For>
                  </div>
                </Show>
              </div>
            </>
          )}
        </Show>
      </section>

      <Show when={sheet()}>
        {(s) => <TaskSheet task={s().task} convert={s().convert} me={data()?.me ?? ""} zone={zone()} onClose={() => setSheet(null)} onDone={saved} />}
      </Show>
    </div>
  );
}
