// Passkeys (WebAuthn): sign in without a password or SSH. The private key
// stays in the user's password manager, device or security key; the server
// keeps only the public key. Options and answers travel as JSON with
// base64url binary fields (the encoding of the WebAuthn JSON helpers).
import { createSignal, For, onSettled, Show } from "solid-js";
import { api, type Passkey, type SessionInfo } from "./api";
import { session } from "./state";
import { IconKey } from "./ui/icons";
import { askText, confirmAction, toast, toastError } from "./ui/overlays";

function fromB64u(s: string): ArrayBuffer {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out.buffer;
}

function toB64u(buf: ArrayBuffer | ArrayBufferView): string {
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const descriptors = (list?: { id: string }[]) => list?.map((c) => ({ ...c, id: fromB64u(c.id) }));

function credentialJSON(cred: PublicKeyCredential) {
  const r = cred.response as AuthenticatorAttestationResponse & AuthenticatorAssertionResponse;
  const response: Record<string, unknown> = { clientDataJSON: toB64u(r.clientDataJSON) };
  if ("attestationObject" in r && r.attestationObject) {
    response.attestationObject = toB64u(r.attestationObject);
    response.transports = r.getTransports?.() ?? [];
  } else {
    response.authenticatorData = toB64u(r.authenticatorData);
    response.signature = toB64u(r.signature);
    if (r.userHandle) response.userHandle = toB64u(r.userHandle);
  }
  return {
    id: cred.id,
    rawId: toB64u(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults(),
    response,
  };
}

/** Why passkeys can't work at this address, or null if they can. */
export function passkeyBlocker(): string | null {
  if (!window.PublicKeyCredential || !navigator.credentials) return "This browser does not support passkeys.";
  if (!window.isSecureContext) return "Passkeys need HTTPS with a certificate the browser trusts.";
  const h = location.hostname;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || h.startsWith("["))
    return "Passkeys need a domain name: they don't work when the server is opened by its IP address.";
  return null;
}

/** null when the user cancelled; throws a readable error otherwise. */
function browserError(e: unknown): null {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "AbortError") return null;
  if (name === "InvalidStateError") throw new Error("This passkey is already registered here");
  if (name === "SecurityError")
    throw new Error("The browser refused passkeys at this address: they need a domain name and an HTTPS certificate it trusts (not self-signed)");
  throw e instanceof Error ? e : new Error(String(e));
}

function defaultName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

/** Sign in with a passkey; null if the user cancelled. */
export async function passkeySignIn(): Promise<SessionInfo | null> {
  const { id, options } = await api.passkeyLoginBegin();
  const pk = options.publicKey;
  let cred: Credential | null;
  try {
    cred = await navigator.credentials.get({
      publicKey: { ...pk, challenge: fromB64u(pk.challenge), allowCredentials: descriptors(pk.allowCredentials) },
    });
  } catch (e) {
    return browserError(e);
  }
  if (!cred) return null;
  return api.passkeyLogin(id, credentialJSON(cred as PublicKeyCredential));
}

/** Create a passkey for the current user, then offer to name it. */
export async function addPasskey(): Promise<Passkey | null> {
  const { id, options } = await api.passkeyRegisterBegin();
  const pk = options.publicKey;
  let cred: Credential | null;
  try {
    cred = await navigator.credentials.create({
      publicKey: {
        ...pk,
        challenge: fromB64u(pk.challenge),
        user: { ...pk.user, id: fromB64u(pk.user.id) },
        excludeCredentials: descriptors(pk.excludeCredentials),
      },
    });
  } catch (e) {
    return browserError(e);
  }
  if (!cred) return null;
  let key = await api.passkeyRegister(id, defaultName(), credentialJSON(cred as PublicKeyCredential));
  const name = await askText("Name This Passkey", key.name, {
    message: "To recognize it later: the password manager, device or security key that keeps it.",
    confirm: "Save",
  });
  if (name && name !== key.name) key = await api.passkeyRename(key.id, name).catch(() => key);
  toast("Passkey added");
  return key;
}

const [managerOpen, setManagerOpen] = createSignal(false);
const [offerOpen, setOfferOpen] = createSignal(false);

export const openPasskeys = () => setManagerOpen(true);

/** After a sign-in link: suggest a passkey if the user has none yet. */
export async function offerPasskey() {
  if (passkeyBlocker()) return;
  try {
    const r = await api.passkeys();
    if (r.available && r.passkeys.length === 0) setOfferOpen(true);
  } catch {}
}

const dayFmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });
function day(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  return days === 0 ? "today" : days === 1 ? "yesterday" : dayFmt.format(d);
}

function PasskeyManager() {
  const [list, setList] = createSignal<Passkey[] | null>(null);
  const [busy, setBusy] = createSignal(false);
  const blocker = passkeyBlocker();
  const close = () => setManagerOpen(false);

  const load = () => api.passkeys().then((r) => setList(r.passkeys), (e) => (toastError(e), setList([])));
  onSettled(() => {
    load();
  });

  async function add() {
    setBusy(true);
    try {
      if (await addPasskey()) load();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  async function rename(k: Passkey) {
    const name = await askText("Rename Passkey", k.name, { confirm: "Rename" });
    if (!name || name === k.name) return;
    api.passkeyRename(k.id, name).then(load, toastError);
  }

  async function remove(k: Passkey) {
    const ok = await confirmAction(
      `Remove “${k.name}”?`,
      "You won't be able to sign in with it any more. Also delete it from your password manager or device to keep things tidy.",
      "Remove",
      true
    );
    if (ok) api.passkeyRemove(k.id).then(() => (toast("Passkey removed"), load()), toastError);
  }

  return (
    <div class="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div class="modal pk-modal" onKeyDown={(e) => e.key === "Escape" && close()}>
        <div class="modal-icon">
          <IconKey size={26} />
        </div>
        <h3>Passkeys</h3>
        <p class="modal-msg">
          Sign in to this server without a password or SSH, with your password manager, fingerprint, face or security key. The server keeps only the
          public part of each passkey.
        </p>
        <Show when={blocker}>
          <p class="admin-error">{blocker}</p>
        </Show>
        <div class="pk-list">
          <Show when={list()} fallback={<div class="pk-empty">Loading…</div>}>
            {(l) => (
              <Show when={l().length} fallback={<div class="pk-empty">No passkeys yet</div>}>
                <For each={l()} keyed={(k) => k.id}>
                  {(k) => (
                    <div class="pk-row">
                      <IconKey size={16} class="pk-glyph" />
                      <div class="pk-text">
                        <div class="pk-name">{k().name}</div>
                        <div class="pk-meta">
                          {`Added ${day(k().created)}`}
                          {k().lastUsed ? ` · Used ${day(k().lastUsed)}` : " · Never used"}
                          {k().synced ? " · Synced" : ""}
                          {k().rpId !== location.hostname ? ` · for ${k().rpId}` : ""}
                        </div>
                      </div>
                      <button class="link-btn" onClick={() => rename(k())}>
                        Rename
                      </button>
                      <button class="link-danger" onClick={() => remove(k())}>
                        Remove
                      </button>
                    </div>
                  )}
                </For>
              </Show>
            )}
          </Show>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn" onClick={close}>
            Done
          </button>
          <button type="button" class="btn btn-primary" disabled={!!blocker || busy()} onClick={add}>
            {busy() ? "Waiting…" : "Add Passkey"}
          </button>
        </div>
      </div>
    </div>
  );
}

function PasskeyOffer() {
  const [busy, setBusy] = createSignal(false);
  const close = () => setOfferOpen(false);

  async function add() {
    setBusy(true);
    try {
      if (await addPasskey()) close();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div class="modal admin-modal" onKeyDown={(e) => e.key === "Escape" && close()}>
        <div class="modal-icon">
          <IconKey size={26} />
        </div>
        <h3>Skip SSH Next Time</h3>
        <p class="modal-msg">
          {`Add a passkey and sign in to ${session()?.hostname ?? "this server"} directly, with your password manager, fingerprint, face or security key.`}
        </p>
        <div class="modal-actions">
          <button type="button" class="btn" onClick={close}>
            Not Now
          </button>
          <button type="button" class="btn btn-primary" disabled={busy()} onClick={add} ref={(el) => setTimeout(() => el.focus(), 50)}>
            {busy() ? "Waiting…" : "Add Passkey"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function PasskeyHost() {
  return (
    <>
      <Show when={managerOpen()}>
        <PasskeyManager />
      </Show>
      <Show when={offerOpen() && !managerOpen()}>
        <PasskeyOffer />
      </Show>
    </>
  );
}
