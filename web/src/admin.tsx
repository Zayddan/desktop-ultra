// Administrative access (Cockpit model): the user re-enters their password,
// the worker starts a root helper through sudo for this session only.
import { createSignal, onSettled, Show } from "solid-js";
import { api, ApiError, type AdminStatus } from "./api";
import { session } from "./state";
import { IconLock } from "./ui/icons";
import { toast } from "./ui/overlays";

const [status, setStatus] = createSignal<AdminStatus>({ unlocked: false, root: false, likely: false });
export const adminStatus = status;
export const adminUnlocked = () => status().unlocked;

export function refreshAdmin() {
  api.adminStatus().then((s) => {
    if (status().unlocked && !s.unlocked) toast("Administrative access locked after 15 minutes of inactivity");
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

/** Ask for the password if needed. Resolves true once unlocked. */
export function requestAdmin(): Promise<boolean> {
  if (status().unlocked) return Promise.resolve(true);
  setDialogOpen(true);
  return new Promise((resolve) => waiting.push(resolve));
}

export async function lockAdmin() {
  try {
    await api.adminLock();
  } catch {}
  setStatus((s) => ({ ...s, unlocked: s.root }));
  toast("Administrative access locked");
}

/** Run fn; if the server says administrative access is required, ask for it and retry once. */
export async function withAdmin<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError && e.code === "admin_required") {
      setStatus((s) => ({ ...s, unlocked: false }));
      if (await requestAdmin()) return await fn();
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
      toast("Administrative access unlocked");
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
    <div class="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && finish(false)}>
      <form
        class={["modal", "admin-modal", { shake: shake() }]}
        onSubmit={submit}
        onKeyDown={(e) => e.key === "Escape" && finish(false)}
      >
        <div class="modal-icon">
          <IconLock size={26} />
        </div>
        <h3>Administrative Access</h3>
        <p class="modal-msg">
          {nopasswd()
            ? "Your account can use sudo without a password. Unlock to manage the system as root; access lasts until you lock it or log out."
            : "Enter your password to manage the system as root with sudo. Access lasts until you lock it or log out."}
        </p>
        <Show when={nopasswd() === false}>
        <input
          ref={input}
          class="input"
          type="password"
          autocomplete="current-password"
          placeholder={`Password for ${session()?.user.name ?? "your account"}`}
          value={password()}
          onInput={(e) => setPassword(e.currentTarget.value)}
          disabled={busy()}
        />
        </Show>
        <Show when={error()}>
          <p class="admin-error">{error()}</p>
        </Show>
        <Show when={!error() && !status().likely && nopasswd() === false}>
          <p class="admin-hint">Your account is not in a sudo group; sudo may refuse it.</p>
        </Show>
        <div class="modal-actions">
          <button type="button" class="btn" onClick={() => finish(false)}>
            Cancel
          </button>
          <button ref={unlockBtn} type="submit" class="btn btn-primary" disabled={busy() || nopasswd() === null || (!nopasswd() && !password())}>
            {busy() ? "Checking…" : "Unlock"}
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
