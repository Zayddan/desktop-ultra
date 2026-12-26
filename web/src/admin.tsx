// Administrative access (Cockpit model): the user re-enters their password,
// the worker starts a root helper through sudo for this session only.
import { createSignal, onSettled, Show } from "solid-js";
import { api, ApiError, type AdminStatus } from "./api";
import { session } from "./state";
import { IconLock } from "./ui/icons";
import { useModal } from "./ui/focus";
import { toast } from "./ui/overlays";
import { t } from "./i18n";

// the same status read again keeps the same object: views that reload on it
// (the journal) would otherwise reload with every check
const [status, setStatus] = createSignal<AdminStatus>(
  { unlocked: false, root: false, likely: false },
  { equals: (a, b) => a.unlocked === b.unlocked && a.root === b.root && a.likely === b.likely && a.nopasswd === b.nopasswd }
);
export const adminStatus = status;
export const adminUnlocked = () => status().unlocked;

export function refreshAdmin() {
  api.adminStatus().then((s) => {
    if (status().unlocked && !s.unlocked) toast(t("admin.lockedIdle"));
    setStatus(s);
  }, () => {});
}

// the worker locks administrative access on its own after a while: keep the
// menu bar in step
setInterval(() => {
  if (status().unlocked && !status().root) refreshAdmin();
}, 60_000);

const [dialogOpen, setDialogOpen] = createSignal(false);
let waiting: ((ok: boolean) => void)[] = [];

function finish(ok: boolean) {
  setDialogOpen(false);
  const w = waiting;
  waiting = [];
  w.forEach((f) => f(ok));
}

function ask(): Promise<boolean> {
  setDialogOpen(true);
  return new Promise((resolve) => waiting.push(resolve));
}

/** Ask for the password if needed. Resolves true once unlocked. */
export function requestAdmin(): Promise<boolean> {
  return status().unlocked ? Promise.resolve(true) : ask();
}

/** requestAdmin, for what can't be retried: asks the server first, which may
 *  have locked access since. */
export async function ensureAdmin(): Promise<boolean> {
  // not read back from status(): a signal just set still gives its old value
  const s = await api.adminStatus().catch(status);
  setStatus(s);
  return s.unlocked || ask();
}

export async function lockAdmin() {
  try {
    await api.adminLock();
  } catch {}
  setStatus((s) => ({ ...s, unlocked: s.root }));
  toast(t("admin.locked"));
}

/** Run fn; if the server says administrative access is required, ask for it and retry once. */
export async function withAdmin<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError && e.code === "admin_required") {
      setStatus((s) => ({ ...s, unlocked: false }));
      if (await ask()) return await fn();
      return undefined;
    }
    throw e;
  }
}

function AdminDialog() {
  const [password, setPassword] = createSignal("");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [shake, setShake] = createSignal(false);
  // null while probing; true when sudo needs no password (key-only accounts)
  const [nopasswd, setNopasswd] = createSignal<boolean | null>(null);
  let input: HTMLInputElement | undefined;
  let unlockBtn: HTMLButtonElement | undefined;
  let box: HTMLFormElement | undefined;
  useModal(() => box);

  onSettled(() => {
    api.adminStatus(true).then(
      (s) => {
        setStatus(s);
        setNopasswd(!!s.nopasswd);
        queueMicrotask(() => (s.nopasswd ? unlockBtn : input)?.focus());
      },
      () => setNopasswd(false)
    );
  });

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy() || (!password() && !nopasswd())) return;
    setBusy(true);
    setError("");
    try {
      await api.adminUnlock(nopasswd() ? "" : password());
      setStatus((s) => ({ ...s, unlocked: true }));
      toast(t("admin.unlocked"));
      finish(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg.charAt(0).toUpperCase() + msg.slice(1));
      setPassword("");
      setShake(true);
      setTimeout(() => setShake(false), 450);
      input?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="modal-backdrop" role="dialog" aria-modal="true" aria-label={t("admin.title")} onPointerDown={(e) => e.target === e.currentTarget && finish(false)}>
      <form
        ref={box}
        class={["modal", "admin-modal", { shake: shake() }]}
        onSubmit={submit}
        onKeyDown={(e) => e.key === "Escape" && finish(false)}
      >
        <div class="modal-icon">
          <IconLock size={26} />
        </div>
        <h3>{t("admin.title")}</h3>
        <p class="modal-msg">
          {nopasswd()
            ? t("admin.nopasswd")
            : t("admin.password")}
        </p>
        <Show when={nopasswd() === false}>
        <input
          ref={input}
          class="input"
          type="password"
          aria-label={t("login.password")}
          autocomplete="current-password"
          placeholder={session()?.user.name ? t("admin.passwordFor", { user: session()!.user.name }) : t("login.password")}
          value={password()}
          onInput={(e) => setPassword(e.currentTarget.value)}
          disabled={busy()}
        />
        </Show>
        <Show when={error()}>
          <p class="admin-error" role="alert">{error()}</p>
        </Show>
        <Show when={!error() && !status().likely && nopasswd() === false}>
          <p class="admin-hint">{t("admin.notSudoer")}</p>
        </Show>
        <div class="modal-actions">
          <button type="button" class="btn" onClick={() => finish(false)}>
            {t("common.cancel")}
          </button>
          <button ref={unlockBtn} type="submit" class="btn btn-primary" disabled={busy() || nopasswd() === null || (!nopasswd() && !password())}>
            {busy() ? t("admin.checking") : t("admin.unlock")}
          </button>
        </div>
      </form>
    </div>
  );
}

export function AdminDialogHost() {
  return (
    <Show when={dialogOpen()}>
      <AdminDialog />
    </Show>
  );
}
