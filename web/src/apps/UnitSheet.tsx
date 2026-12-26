// The dialogs of Services: a new service, and a change to a service's file.
import { createSignal, For, onSettled, Show, untrack } from "solid-js";
import { api, type ServiceDetail } from "../api";
import { withAdmin } from "../admin";
import { errText, Field, Sheet, Switch, TextInput } from "../ui/form";
import { IconWarning } from "../ui/icons";
import { confirmAction, toast } from "../ui/overlays";
import { t } from "../i18n";

const short = (name: string) => name.replace(/\.service$/, "");

function UnitText(props: { value: string; rows: number; placeholder?: string; onInput: (v: string) => void }) {
  return (
    <textarea
      class="input mono task-command unit-text"
      data-bwignore="true"
      data-1p-ignore="true"
      data-lpignore="true"
      rows={props.rows}
      wrap="off"
      spellcheck={false}
      placeholder={props.placeholder}
      value={props.value}
      onInput={(e) => props.onInput(e.currentTarget.value)}
    />
  );
}

function Problems(props: { list: string[] }) {
  return (
    <Show when={props.list.length}>
      <div class="banner banner-err unit-problems">
        <IconWarning size={15} />
        <div>
          <strong>{t("services.problems")}</strong>
          <For each={props.list}>{(p) => <p class="mono">{p}</p>}</For>
        </div>
      </div>
    </Show>
  );
}

/** saves once checked; a second go saves in spite of what the check found */
function useSave(done: () => void) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [problems, setProblems] = createSignal<string[]>([]);
  const save = async (e: { name: string; text: string; new?: boolean; version?: string; start?: boolean }) => {
    setBusy(true);
    setError("");
    try {
      const r = await withAdmin(() => api.saveUnit({ ...e, force: untrack(problems).length > 0 }));
      if (r?.problems?.length) setProblems(r.problems);
      else if (r) done();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, problems, save, touched: () => setProblems([]) };
}

const leave = () => confirmAction(t("services.discardTitle"), t("editor.unsavedText"), t("services.discard"), true);

export function EditUnitSheet(props: { detail: ServiceDetail; onClose: () => void; onSaved: () => void }) {
  const d = untrack(() => props.detail);
  const override = d.Editing === "override";
  const before = String(d.EditText ?? "");
  const [text, setText] = createSignal(before);
  const s = useSave(() => {
    toast(t("services.saved", { name: short(d.Id) }));
    props.onSaved();
  });
  const cancel = async () => {
    if (untrack(text) === before || (await leave())) props.onClose();
  };
  return (
    <Sheet
      title={t("services.editTitle", { name: short(d.Id) })}
      confirm={t(s.problems().length ? "services.saveAnyway" : "common.save")}
      wide
      busy={s.busy()}
      disabled={text() === before || (!override && !text().trim())}
      error={s.error()}
      onCancel={cancel}
      onSubmit={() => s.save({ name: d.Id, text: text(), version: String(d.EditVersion ?? "") })}
    >
      <Show when={override}>
        <p class="sheet-text">{t("services.overrideText")}</p>
      </Show>
      <UnitText
        value={text()}
        rows={override ? 9 : 18}
        placeholder={override ? "[Service]\nMemoryMax=500M" : undefined}
        onInput={(v) => {
          setText(v);
          s.touched();
        }}
      />
      <Problems list={s.problems()} />
    </Sheet>
  );
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").trim();

export function NewUnitSheet(props: { me: string; onClose: () => void; onSaved: (name: string) => void }) {
  const me = untrack(() => props.me);
  const [name, setName] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [command, setCommand] = createSignal("");
  const [folder, setFolder] = createSignal("");
  const [user, setUser] = createSignal(me);
  const [users, setUsers] = createSignal([...new Set([me, "root"])]);
  const [restart, setRestart] = createSignal(true);
  const [start, setStart] = createSignal(true);
  // the form writes the file, until the file is changed by hand
  const [typed, setTyped] = createSignal<string | null>(null);
  const [view, setView] = createSignal<"form" | "file">("form");
  const unit = () => `${short(name().trim())}.service`;
  const s = useSave(() => {
    toast(t("services.created", { name: short(untrack(unit)) }));
    props.onSaved(untrack(unit));
  });
  onSettled(() => {
    api.accounts().then(
      (a) => setUsers((known) => [...new Set([...known, ...a.users.filter((u) => !u.system).map((u) => u.name)])]),
      () => {}
    );
  });
  const built = () =>
    [
      "[Unit]",
      `Description=${oneLine(description()) || short(name().trim())}`,
      "Wants=network-online.target",
      "After=network-online.target",
      "",
      "[Service]",
      `ExecStart=${oneLine(command())}`,
      `User=${user()}`,
      ...(folder().trim() ? [`WorkingDirectory=${oneLine(folder())}`] : []),
      ...(restart() ? ["Restart=on-failure", "RestartSec=5"] : []),
      "",
      "[Install]",
      "WantedBy=multi-user.target",
      "",
    ].join("\n");
  const text = () => typed() ?? built();
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    s.touched();
  };
  const cancel = async () => {
    if (!untrack(() => name() || command() || typed()) || (await leave())) props.onClose();
  };
  async function toForm() {
    if (untrack(typed) !== null && !(await confirmAction(t("services.backTitle"), t("services.backText"), t("services.backConfirm"), true))) return;
    setTyped(null);
    s.touched();
    setView("form");
  }
  return (
    <Sheet
      title={t("services.newTitle")}
      confirm={t(s.problems().length ? "services.createAnyway" : "tasks.create")}
      wide
      busy={s.busy()}
      disabled={!name().trim() || (typed() === null ? !command().trim() : !typed()!.trim())}
      error={s.error()}
      onCancel={cancel}
      onSubmit={() => s.save({ name: unit(), text: text(), new: true, start: start() })}
    >
      <div class="segmented segmented-text disk-kind">
        <button type="button" class={{ on: view() === "form" }} aria-pressed={view() === "form" ? "true" : "false"} onClick={() => view() === "file" && toForm()}>{t("services.form")}</button>
        <button type="button" class={{ on: view() === "file" }} aria-pressed={view() === "file" ? "true" : "false"} onClick={() => setView("file")}>{t("services.unitFile")}</button>
      </div>
      <Field label={t("tasks.name")}>
        <TextInput value={name()} mono autofocus placeholder="my-app" onInput={change(setName)} />
      </Field>
      <Show when={view() === "form"} fallback={<UnitText value={text()} rows={15} onInput={change(setTyped)} />}>
        <Field label={t("services.description")}>
          <TextInput value={description()} placeholder={t("tasks.optional")} onInput={change(setDescription)} />
        </Field>
        <Field label={t("tasks.command")} hint={t("services.commandHint")}>
          <TextInput value={command()} mono placeholder="/usr/bin/node /srv/app/server.js" onInput={change(setCommand)} />
        </Field>
        <div class="field-pair">
          <Field label={t("services.runsAs")}>
            <select class="select" value={user()} onChange={(e) => change(setUser)(e.currentTarget.value)}>
              <For each={users()}>{(u) => <option value={u}>{u}</option>}</For>
            </select>
          </Field>
          <Field label={t("services.folder")}>
            <TextInput value={folder()} mono placeholder={t("tasks.optional")} onInput={change(setFolder)} />
          </Field>
        </div>
        <div class="field-switch">
          <div>
            <span>{t("services.restartFailed")}</span>
          </div>
          <Switch on={restart()} onChange={change(setRestart)} label={t("services.restartFailed")} />
        </div>
      </Show>
      <div class="field-switch">
        <div>
          <span>{t("services.startNow")}</span>
        </div>
        <Switch on={start()} onChange={setStart} label={t("services.startNow")} />
      </div>
      <Problems list={s.problems()} />
    </Sheet>
  );
}
