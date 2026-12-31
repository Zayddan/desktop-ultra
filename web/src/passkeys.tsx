// Passkeys (WebAuthn): sign in without a password or SSH. The private key
// stays in the user's password manager, device or security key; the server
// keeps only the public key. Options and answers travel as JSON with
// base64url binary fields (the encoding of the WebAuthn JSON helpers).
import { createSignal, For, onSettled, Show } from "solid-js";
import { api, type Passkey, type SessionInfo } from "./api";
import { session } from "./state";
import { IconKey } from "./ui/icons";
import { useModal } from "./ui/focus";
import { askText, confirmAction, toast, toastError } from "./ui/overlays";
import { t, locale } from "./i18n";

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
  if (!window.PublicKeyCredential || !navigator.credentials) return t("passkeys.noBrowser");
  if (!window.isSecureContext) return t("passkeys.needHttps");
  const h = location.hostname;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || h.startsWith("["))
    return t("passkeys.needDomain");
  return null;
}

/** null when the user cancelled; throws a readable error otherwise. */
function browserError(e: unknown): null {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "AbortError") return null;
  if (name === "InvalidStateError") throw new Error(t("passkeys.already"));
  if (name === "SecurityError")
    throw new Error(t("passkeys.refused"));
  throw e instanceof Error ? e : new Error(String(e));
}

function defaultName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : t("passkeys.browser");
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? t("passkeys.defaultName", { browser, os }) : browser;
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
  const name = await askText(t("passkeys.nameTitle"), key.name, {
    message: t("passkeys.nameText"),
    confirm: t("common.save"),
  });
  if (name && name !== key.name) key = await api.passkeyRename(key.id, name).catch(() => key);
  toast(t("passkeys.added"));
  return key;
}

const [managerOpen, setManagerOpen] = createSignal(false);
const [offerOpen, setOfferOpen] = createSignal(false);

export const openPasskeys = () => setManagerOpen(true);
export { managerOpen as passkeysOpen };

/** After a sign-in link: suggest a passkey if the user has none yet. */
export async function offerPasskey() {
  if (passkeyBlocker()) return;
  try {
    const r = await api.passkeys();
    if (r.available && r.passkeys.length === 0) setOfferOpen(true);
  } catch {}
}

const dayFmt = new Intl.DateTimeFormat(locale(), { month: "short", day: "numeric", year: "numeric" });
function day(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  return days === 0 ? t("time.today") : days === 1 ? t("time.yesterday") : dayFmt.format(d);
}

function PasskeyManager() {
  const [list, setList] = createSignal<Passkey[] | null>(null);
  const [busy, setBusy] = createSignal(false);
  const blocker = passkeyBlocker();
  const close = () => setManagerOpen(false);
  let box: HTMLDivElement | undefined;
  useModal(() => box);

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
    const name = await askText(t("passkeys.renameTitle"), k.name, { confirm: t("common.rename") });
    if (!name || name === k.name) return;
    api.passkeyRename(k.id, name).then(load, toastError);
  }

  async function remove(k: Passkey) {
    const needed = !(list() ?? []).some((o) => o.id !== k.id && o.rpId === k.rpId) && (await api.hello().catch(() => null))?.passwords === false;
    const ok = await confirmAction(
      t("passkeys.removeTitle", { name: k.name }),
      needed ? t("passkeys.removeLastText") : t("passkeys.removeText"),
      t("common.remove"),
      true
    );
    if (ok) api.passkeyRemove(k.id).then(() => (toast(t("passkeys.removed")), load()), toastError);
  }

  return (
    <div class="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={box} class="modal pk-modal" role="dialog" aria-modal="true" aria-label={t("passkeys.title")} onKeyDown={(e) => e.key === "Escape" && close()}>
        <div class="modal-icon">
          <IconKey size={26} />
        </div>
        <h3>{t("passkeys.title")}</h3>
        <p class="modal-msg">
          {t("passkeys.intro")}
        </p>
        <Show when={blocker}>
          <p class="admin-error">{blocker}</p>
        </Show>
        <div class="pk-list">
          <Show when={list()} fallback={<div class="pk-empty">{t("common.loading")}</div>}>
            {(l) => (
              <Show when={l().length} fallback={<div class="pk-empty">{t("passkeys.none")}</div>}>
                <For each={l()} keyed={(k) => k.id}>
                  {(k) => (
                    <div class="pk-row">
                      <IconKey size={16} class="pk-glyph" />
                      <div class="pk-text">
                        <div class="pk-name">{k().name}</div>
                        <div class="pk-meta">
                          {t("passkeys.addedOn", { date: day(k().created) })}
                          {" · " + (k().lastUsed ? t("passkeys.usedOn", { date: day(k().lastUsed!) }) : t("passkeys.neverUsed"))}
                          {k().synced ? " · " + t("passkeys.synced") : ""}
                          {k().rpId !== location.hostname ? " · " + t("passkeys.forSite", { site: k().rpId }) : ""}
                        </div>
                      </div>
                      <button class="link-btn" onClick={() => rename(k())}>
                        {t("common.rename")}
                      </button>
                      <button class="link-danger" onClick={() => remove(k())}>
                        {t("common.remove")}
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
            {t("common.done")}
          </button>
          <button type="button" class="btn btn-primary" disabled={!!blocker || busy()} onClick={add}>
            {busy() ? t("passkeys.waiting") : t("passkeys.add")}
          </button>
        </div>
      </div>
    </div>
  );
}

function PasskeyOffer() {
  const [busy, setBusy] = createSignal(false);
  const close = () => setOfferOpen(false);
  let box: HTMLDivElement | undefined;
  useModal(() => box);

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
      <div ref={box} class="modal admin-modal" role="dialog" aria-modal="true" aria-label={t("passkeys.offerTitle")} onKeyDown={(e) => e.key === "Escape" && close()}>
        <div class="modal-icon">
          <IconKey size={26} />
        </div>
        <h3>{t("passkeys.offerTitle")}</h3>
        <p class="modal-msg">
          {t("passkeys.offerText", { host: session()?.hostname ?? "" })}
        </p>
        <div class="modal-actions">
          <button type="button" class="btn" onClick={close}>
            {t("passkeys.notNow")}
          </button>
          <button type="button" class="btn btn-primary" disabled={busy()} onClick={add} ref={(el) => setTimeout(() => el.focus(), 50)}>
            {busy() ? t("passkeys.waiting") : t("passkeys.add")}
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
