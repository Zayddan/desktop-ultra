// The dialog of Scheduled Tasks: a new task, a change to one, a cron job.
import { createEffect, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { api, type SysUser, type Task } from "../api";
import { withAdmin } from "../admin";
import { errText, Field, Sheet, TextInput } from "../ui/form";
import { toast } from "../ui/overlays";
import { dayName, describe, fromForm, MINUTES, otherZone, runAt, toForm, WEEK, type Every, type ScheduleForm } from "./schedule";
import { t } from "../i18n";

const EVERY: Every[] = ["minutes", "hour", "day", "week", "month", "reboot", "custom"];

const num = (v: string, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.trunc(Number(v)) || lo));

export default function TaskSheet(props: {
  /** the task to change; a cron job to turn into a task with `convert` */
  task?: Task;
  convert?: boolean;
  me: string;
  zone: string;
  onClose: () => void;
  onDone: (saved: { id?: string; cron?: { schedule: string; command: string } }) => void;
}) {
  const { task, convert, me, zone } = untrack(() => ({ task: props.task, convert: props.convert, me: props.me, zone: props.zone }));
  const cron = task?.kind === "cron" && !convert;
  const [name, setName] = createSignal(task ? task.name || (convert ? task.command.replace(/\\/g, "").slice(0, 60) : "") : "");
  const [command, setCommand] = createSignal((convert ? task?.script : task?.command) ?? "");
  const [user, setUser] = createSignal(task?.user ?? me);
  const [form, setForm] = createSignal<ScheduleForm>(toForm(task?.schedule ?? "0 3 * * *"));
  const [users, setUsers] = createSignal<string[]>([...new Set([task?.user ?? me, me, "root"])]);
  const [preview, setPreview] = createSignal("");
  const [wrong, setWrong] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const patch = (p: Partial<ScheduleForm>) => setForm((f) => ({ ...f, ...p }));

  onSettled(() => {
    api.accounts().then(
      (a) => {
        const people = a.users.filter((u: SysUser) => !u.system).map((u) => u.name);
        setUsers((known) => [...new Set([...known, ...people])]);
      },
      () => {}
    );
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  createEffect(
    () => fromForm(form()),
    (schedule) => {
      clearTimeout(timer);
      const mine = ++asked;
      timer = setTimeout(async () => {
        let text = "";
        let bad = "";
        try {
          const { next } = await api.previewSchedule(schedule);
          text = next.length ? t("tasks.nextRuns", { runs: next.map((n) => runAt(n, zone)).join(", ") }) + (otherZone(zone) ? ` (${t("tasks.serverTime", { zone })})` : "") : "";
        } catch (e) {
          bad = errText(e);
        }
        if (mine !== asked) return;
        setPreview(text);
        setWrong(bad);
      }, 200);
      return () => clearTimeout(timer);
    }
  );

  const toggleDay = (d: number) => {
    const { days } = form();
    const next = days.includes(d) ? days.filter((x) => x !== d) : [...days, d];
    if (next.length) patch({ days: next });
  };
  const barePercent = () => cron && /(^|[^\\])%/.test(command());

  async function save() {
    const schedule = fromForm(form());
    setBusy(true);
    setError("");
    try {
      if (cron) {
        const c = { account: task!.crontab!, version: task!.version!, line: task!.line ?? 0, name: name().trim(), schedule, command: command().trim(), enabled: task!.enabled };
        if (await withAdmin(() => api.changeCron(c).then(() => true))) {
          toast(t("tasks.saved", { name: c.name || c.command }));
          props.onDone({ cron: { schedule, command: c.command } });
        }
        return;
      }
      const replaces = convert ? { account: task!.crontab!, version: task!.version!, line: task!.line ?? 0, delete: true } : undefined;
      const r = await withAdmin(() => api.saveTask({ id: convert ? "" : task?.id ?? "", name: name().trim(), user: user(), schedule, command: command(), replaces }));
      if (r) {
        toast(t("tasks.saved", { name: name().trim() }));
        props.onDone({ id: r.id });
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={t(convert ? "tasks.convertTitle" : cron ? "tasks.editCron" : task ? "tasks.editTitle" : "tasks.newTitle")}
      confirm={t(task ? "common.save" : "tasks.create")}
      wide
      busy={busy()}
      disabled={!!wrong() || !command().trim() || (!cron && !name().trim())}
      error={error()}
      onCancel={props.onClose}
      onSubmit={save}
    >
      <Field label={t("tasks.name")}>
        <TextInput value={name()} autofocus placeholder={cron ? t("tasks.optional") : t("tasks.namePlaceholder")} onInput={setName} />
      </Field>
      <div class="field-pair">
        <Field label={t("tasks.when")}>
          <select class="select" value={form().every} onChange={(e) => patch({ every: e.currentTarget.value as Every, custom: fromForm(untrack(form)) })}>
            <For each={EVERY}>{(e) => <option value={e}>{t(`tasks.every.${e}`)}</option>}</For>
          </select>
        </Field>
        <Show when={form().every === "minutes"}>
          <Field label={t("tasks.interval")}>
            <select class="select" value={String(form().minutes)} onChange={(e) => patch({ minutes: Number(e.currentTarget.value) })}>
              <For each={MINUTES}>{(m) => <option value={String(m)}>{describe(`*/${m} * * * *`)}</option>}</For>
            </select>
          </Field>
        </Show>
        <Show when={form().every === "hour"}>
          <Field label={t("tasks.minute")}>
            <input class="input" type="number" min="0" max="59" value={form().minute} onChange={(e) => patch({ minute: num(e.currentTarget.value, 0, 59) })} />
          </Field>
        </Show>
        <Show when={["day", "week", "month"].includes(form().every)}>
          <Field label={t("tasks.time")}>
            <input class="input" type="time" required value={form().time} onInput={(e) => patch({ time: e.currentTarget.value })} />
          </Field>
        </Show>
        <Show when={form().every === "custom"}>
          <Field label={t("tasks.expression")}>
            <TextInput value={form().custom} mono placeholder="0 3 * * *" onInput={(custom) => patch({ custom })} />
          </Field>
        </Show>
      </div>
      <Show when={form().every === "week"}>
        <div class="task-days">
          <For each={WEEK}>
            {(d) => (
              <button type="button" class={{ on: form().days.includes(d) }} aria-pressed={form().days.includes(d) ? "true" : "false"} aria-label={dayName(d)} onClick={() => toggleDay(d)}>
                {dayName(d, "short")}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={form().every === "month"}>
        <Field label={t("tasks.monthDay")}>
          <input class="input" type="number" min="1" max="31" value={form().monthDay} onChange={(e) => patch({ monthDay: num(e.currentTarget.value, 1, 31) })} />
        </Field>
      </Show>
      <Show when={wrong() || preview()}>
        <p class={["field-hint", { "task-wrong": !!wrong() }]}>{wrong() || preview()}</p>
      </Show>
      <Field label={t("tasks.command")} hint={barePercent() ? t("tasks.percent") : t("tasks.commandHint")}>
        <textarea
          class="input mono task-command"
          data-bwignore="true"
          data-1p-ignore="true"
          data-lpignore="true"
          rows={cron ? 2 : 5}
          spellcheck={false}
          value={command()}
          onInput={(e) => setCommand(cron ? e.currentTarget.value.replace(/\n/g, "") : e.currentTarget.value)}
        />
      </Field>
      <Show when={!cron}>
        <Field label={t("services.runsAs")}>
          <select class="select" value={user()} onChange={(e) => setUser(e.currentTarget.value)}>
            <For each={users()}>{(u) => <option value={u} selected={u === user()}>{u}</option>}</For>
          </select>
        </Field>
      </Show>
    </Sheet>
  );
}
