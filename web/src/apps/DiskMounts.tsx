// The dialogs of Disks: mount a drive, unmount, connect to a network share.
import { createSignal, Show, untrack } from "solid-js";
import { api, type BlockDev, type BootMount, type Filesystem } from "../api";
import { withAdmin } from "../admin";
import { errText, Field, Sheet, Switch, TextInput } from "../ui/form";
import { toast } from "../ui/overlays";
import { launch } from "./registry";
import { t } from "../i18n";

const folderFor = (name: string) =>
  `/mnt/${
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^[-.]+|-+$/g, "")
      .toLowerCase() || "disk"
  }`;

/** runs a change, and keeps the dialog open with the reason when it fails */
function useSubmit(done: () => void) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const submit = async (change: () => Promise<void>, message: string) => {
    setBusy(true);
    setError("");
    try {
      if (await withAdmin(() => change().then(() => true))) {
        toast(message);
        done();
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

function BootSwitch(props: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div class="field-switch">
      <div>
        <span>{t("disks.atStartup")}</span>
        <small>{t("disks.atStartupHint")}</small>
      </div>
      <Switch on={props.on} onChange={props.onChange} label={t("disks.atStartup")} />
    </div>
  );
}

export function MountSheet(props: { dev: BlockDev; onClose: () => void; onDone: () => void }) {
  const dev = untrack(() => props.dev);
  const [mount, setMount] = createSignal(folderFor(dev.label || dev.name));
  const [boot, setBoot] = createSignal(true);
  const s = useSubmit(() => props.onDone());
  return (
    <Sheet
      title={t("disks.mountTitle", { name: dev.label || dev.name })}
      confirm={s.busy() ? t("disks.mounting") : t("disks.mount")}
      busy={s.busy()}
      disabled={!mount().trim()}
      error={s.error()}
      onCancel={props.onClose}
      onSubmit={() => s.submit(() => api.mountDrive({ device: dev.path, mount: mount().trim(), boot: boot() }), t("disks.mountedIn", { mount: mount().trim() }))}
    >
      <Field label={t("disks.folder")} hint={t("disks.folderHint")}>
        <TextInput value={mount()} mono autofocus onInput={setMount} />
      </Field>
      <BootSwitch on={boot()} onChange={setBoot} />
    </Sheet>
  );
}

export function UnmountSheet(props: { fs: Filesystem; boot?: BootMount; onClose: () => void; onDone: () => void }) {
  const { mount, network } = untrack(() => props.fs);
  const boot = untrack(() => props.boot);
  const [forget, setForget] = createSignal(false);
  const s = useSubmit(() => props.onDone());
  return (
    <Sheet
      title={t("disks.unmountTitle", { mount })}
      confirm={s.busy() ? t("disks.unmounting") : t("disks.unmount")}
      busy={s.busy()}
      error={s.error()}
      onCancel={props.onClose}
      onSubmit={() => s.submit(() => api.mountAction("unmount", { mount, forget: forget() }), t("disks.unmounted", { mount }))}
    >
      <p class="muted">{network ? t("disks.unmountShareText") : t("disks.unmountText")}</p>
      <Show when={boot?.ours}>
        <label class="acct-check">
          <input type="checkbox" checked={forget()} disabled={s.busy()} onChange={(e) => setForget(e.currentTarget.checked)} />
          <span>{t("disks.forget")}</span>
        </label>
      </Show>
      <Show when={boot && !boot.ours}>
        <p class="muted">{t("disks.comesBack")}</p>
      </Show>
    </Sheet>
  );
}

export function ShareSheet(props: { missing: { smb: string; nfs: string }; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = createSignal<"smb" | "nfs">("smb");
  const [server, setServer] = createSignal("");
  const [path, setPath] = createSignal("");
  const [user, setUser] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [typed, setTyped] = createSignal<string | null>(null);
  const [boot, setBoot] = createSignal(true);
  const s = useSubmit(() => props.onDone());
  const mount = () => typed() ?? folderFor(path().split("/").filter(Boolean).at(-1) ?? "share");
  const pkg = () => props.missing[kind()];
  return (
    <Sheet
      title={t("disks.shareTitle")}
      confirm={s.busy() ? t("disks.connecting") : t("disks.connect")}
      busy={s.busy()}
      disabled={!!pkg() || !server().trim() || !path().trim() || !mount().trim()}
      error={s.error()}
      onCancel={props.onClose}
      onSubmit={() =>
        s.submit(
          () =>
            api.mountShare({
              kind: kind(),
              server: server().trim(),
              path: path().trim(),
              user: kind() === "smb" ? user().trim() : "",
              password: kind() === "smb" ? password() : "",
              mount: mount().trim(),
              boot: boot(),
            }),
          t("disks.mountedIn", { mount: mount().trim() })
        )
      }
    >
      <div class="segmented segmented-text disk-kind">
        <button type="button" class={{ on: kind() === "smb" }} aria-pressed={kind() === "smb" ? "true" : "false"} onClick={() => setKind("smb")}>SMB</button>
        <button type="button" class={{ on: kind() === "nfs" }} aria-pressed={kind() === "nfs" ? "true" : "false"} onClick={() => setKind("nfs")}>NFS</button>
      </div>
      <Show when={pkg()}>
        <div class="banner disk-smart">
          <span>{t("disks.needPackage", { name: pkg() })}</span>
          <button
            type="button"
            class="btn btn-small"
            onClick={() => {
              launch("packages", { query: pkg() });
              props.onClose();
            }}
          >
            {t("disks.findSmart")}
          </button>
        </div>
      </Show>
      <Field label={t("disks.server")}>
        <TextInput value={server()} mono autofocus placeholder="192.168.1.20" onInput={setServer} />
      </Field>
      <Field label={kind() === "smb" ? t("disks.shareName") : t("disks.sharePath")}>
        <TextInput value={path()} mono placeholder={kind() === "smb" ? "media" : "/export/media"} onInput={setPath} />
      </Field>
      <Show when={kind() === "smb"}>
        <div class="field-pair">
          <Field label={t("disks.shareUser")}>
            <TextInput value={user()} onInput={setUser} />
          </Field>
          <Field label={t("users.password")}>
            <TextInput type="password" autocomplete="new-password" value={password()} onInput={setPassword} />
          </Field>
        </div>
        <p class="field-hint">{t("disks.guestHint")}</p>
      </Show>
      <Field label={t("disks.folder")} hint={t("disks.shareFolderHint")}>
        <TextInput value={mount()} mono onInput={setTyped} />
      </Field>
      <BootSwitch on={boot()} onChange={setBoot} />
    </Sheet>
  );
}
