import { createSignal, onSettled, Show } from "solid-js";
import { api } from "./api";
import { linkToken, setLinkToken, setSession, uiPrefs } from "./state";
import { BrandIcon, IconForward, IconKey } from "./ui/icons";
import { offerPasskey, passkeyBlocker, passkeySignIn } from "./passkeys";
import { locale, t } from "./i18n";

const blurAll = () => (document.activeElement as HTMLElement | null)?.blur?.();

const dayFmt = new Intl.DateTimeFormat(locale(), { weekday: "long", month: "long", day: "numeric" });

/** Opened from a `desktop-ultra login` link: confirm, then sign in. */
function LinkCard(props: { onFail: (msg: string) => void }) {
  const [who, setWho] = createSignal<{ user: string; fullName: string } | null>(null);
  const [busy, setBusy] = createSignal(false);

  const fail = (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    setLinkToken(null);
    props.onFail(t("login.linkFailed", { error: msg.charAt(0).toUpperCase() + msg.slice(1) }));
  };

  onSettled(() => {
    api.loginLink(linkToken()!, true).then(setWho, fail);
  });

  async function go() {
    setBusy(true);
    try {
      const s = await api.loginLink(linkToken()!, false);
      blurAll();
      setSession(s);
      setLinkToken(null);
      void offerPasskey();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="lock-card">
      <Show when={who()} fallback={<BrandIcon class="lock-logo" size={84} />}>
        {(w) => (
          <div class="lock-avatar">
            <span>{w().user[0]?.toUpperCase()}</span>
          </div>
        )}
      </Show>
      <h1 class="lock-title">{who() ? (who()!.fullName || who()!.user) : t("login.link")}</h1>
      <p class="lock-host">{who() ? t("login.linkAs", { user: who()!.user }) : t("login.linkChecking")}</p>
      <button class="lock-go" disabled={!who() || busy()} onClick={go} ref={(el) => setTimeout(() => el.focus(), 50)}>
        <Show when={!busy()} fallback={<span class="spinner" />}>
          <span>{t("login.continueAs", { user: who()?.user ?? "…" })}</span>
          <IconForward size={15} />
        </Show>
      </button>
      <button class="lock-alt-btn" onClick={() => setLinkToken(null)}>
        {t("login.otherAccount")}
      </button>
    </div>
  );
}

/** the time as the clock settings say, without AM/PM (too big for it here) */
function lockTime(d: Date) {
  return new Intl.DateTimeFormat(locale(), {
    hour: uiPrefs.clock24 ? "2-digit" : "numeric",
    minute: "2-digit",
    second: uiPrefs.clockSeconds ? "2-digit" : undefined,
    hourCycle: uiPrefs.clock24 ? "h23" : "h12",
  })
    .format(d)
    .replace(/\s?[AP]M$/i, "");
}

export default function Login() {
  const [username, setUsername] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [shake, setShake] = createSignal(false);
  const [now, setNow] = createSignal(new Date());
  const [help, setHelp] = createSignal(false);
  // what can sign in here, once the server said it
  const [ways, setWays] = createSignal<{ passwords: boolean; links: boolean } | null>(null);
  let passEl: HTMLInputElement | undefined;

  onSettled(() => {
    api.hello().then(
      (h) => setWays({ passwords: h.passwords !== false, links: h.links !== false }),
      () => setWays({ passwords: true, links: true })
    );
  });

  onSettled(() => {
    // on the second when seconds are shown
    const t = setInterval(() => setNow(new Date()), uiPrefs.clockSeconds ? 1000 : 5000);
    return () => clearInterval(t);
  });

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy() || !ways()) return;
    if (!ways()!.passwords) return withPasskey();
    if (!username().trim()) return;
    setBusy(true);
    setError("");
    try {
      const s = await api.login(username().trim(), password());
      blurAll();
      setSession(s);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg.charAt(0).toUpperCase() + msg.slice(1));
      setPassword("");
      setShake(true);
      setTimeout(() => setShake(false), 500);
      passEl?.focus();
    } finally {
      setBusy(false);
    }
  }

  const blocker = passkeyBlocker();
  async function withPasskey() {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      const s = await passkeySignIn();
      if (s) {
        blurAll();
        setSession(s);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg.charAt(0).toUpperCase() + msg.slice(1));
    } finally {
      setBusy(false);
    }
  }

  const initial = () => (username().trim()[0] ?? "").toUpperCase();

  return (
    <div class={["shell", "login-screen", uiPrefs.wallpaper.startsWith("custom:") ? "wp-aurora" : `wp-${uiPrefs.wallpaper}`]}>
      <div class="wallpaper blurred" />
      <Show when={!linkToken()} fallback={<LinkCard onFail={setError} />}>
      <form class={["lock-card", { shake: shake() }]} onSubmit={submit}>
        <Show when={initial()} fallback={<BrandIcon class="lock-logo" size={84} />}>
          <div class="lock-avatar">{initial()}</div>
        </Show>
        <h1 class="lock-title">Desktop Ultra</h1>
        <Show when={ways()}>
          <Show
            when={ways()!.passwords}
            fallback={
              <Show when={!blocker} fallback={<p class="lock-msg">{blocker}</p>}>
                <button class="lock-go" type="submit" disabled={busy()} ref={(el) => setTimeout(() => el.focus(), 50)}>
                  <Show when={!busy()} fallback={<span class="spinner" />}>
                    <IconKey size={15} />
                    <span>{t("login.withPasskey")}</span>
                  </Show>
                </button>
              </Show>
            }
          >
            <input
              class="lock-input"
              name="username"
              placeholder={t("login.username")}
              autocomplete="username"
              autocapitalize="off"
              spellcheck={false}
              value={username()}
              onInput={(e) => setUsername(e.currentTarget.value)}
              ref={(el) => setTimeout(() => el.focus())}
              required
            />
            <input
              ref={passEl}
              class="lock-input"
              type="password"
              name="password"
              placeholder={t("login.password")}
              autocomplete="current-password"
              value={password()}
              onInput={(e) => setPassword(e.currentTarget.value)}
            />
            <button class="lock-go" type="submit" disabled={busy() || !username().trim()}>
              <Show when={!busy()} fallback={<span class="spinner" />}>
                <span>{t("login.logIn")}</span>
                <IconForward size={15} />
              </Show>
            </button>
          </Show>
        </Show>
        <Show when={error()}>
          <div class="lock-msg error" role="alert">
            {error()}
          </div>
        </Show>
        <Show when={ways() && (ways()!.passwords || ways()!.links)}>
          <div class="lock-links">
            <Show when={!blocker && ways()!.passwords}>
              <button type="button" class="lock-alt-btn" onClick={withPasskey} disabled={busy()}>
                <IconKey size={13} /> {t("login.passkey")}
              </button>
              <span class="lock-links-sep" />
            </Show>
            <button type="button" class="lock-alt-btn" aria-expanded={help() ? "true" : "false"} onClick={() => setHelp(!help())}>
              {t("login.cantSignIn")}
            </button>
          </div>
          <Show when={help()}>
            <p class="lock-alt">
              {ways()!.passwords ? t("login.helpBefore") : t("login.helpPasskey")}<code>desktop-ultra login</code>{t("login.helpAfter")}
            </p>
          </Show>
        </Show>
      </form>
      </Show>
      <div class="lock-clock">
        <div class="lock-time">{lockTime(now())}</div>
        <div class="lock-day">{dayFmt.format(now())}</div>
      </div>
    </div>
  );
}
