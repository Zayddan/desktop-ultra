// Settings: Desktop Ultra's own settings (how it is reached, sessions).
// Saved to /etc/desktop-ultra/config.json by the admin helper, then the
// service restarts; the change must be confirmed within 3 minutes or the
// previous settings come back on their own.
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, type DuSettings, type DuSettingsState } from "../api";
import { withAdmin } from "../admin";
import { Group, Hero, Row, Switch, TextInput, errText } from "../ui/form";
import { G } from "../ui/glyphs";
import { IconCopy, IconWarning } from "../ui/icons";
import { confirmAction, toast, toastError } from "../ui/overlays";
import type { WinState } from "../wm/store";

type Mode = "direct" | "proxy";
type Where = "host" | "docker" | "remote";
type Guide = "npm" | "nginx" | "caddy" | "traefik";

const TIMEOUTS = [15, 30, 60, 120, 240, 480, 1440];
const timeoutLabel = (m: number) => (m < 60 ? `${m} minutes` : m === 60 ? "1 hour" : m < 1440 ? `${m / 60} hours` : "1 day");

function splitListen(listen: string) {
  const m = listen.match(/^(?:\[([^\]]*)\]|([^:]*)):(\d+)$/);
  if (!m) return { host: "", port: 8443 };
  return { host: m[1] ?? m[2] ?? "", port: +m[3] };
}
const joinListen = (host: string, port: number) => `${host.includes(":") ? `[${host}]` : host}:${port}`;

const IP_RE = /^(\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?|[0-9a-f:]+(\/\d{1,3})?)$/i;

export default function Settings(_props: { win: WinState }) {
  const [state, setState] = createSignal<DuSettingsState | null>(null);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [restarting, setRestarting] = createSignal<{ url: string; same: boolean } | null>(null);

  const [mode, setMode] = createSignal<Mode>("direct");
  const [port, setPort] = createSignal("8443");
  const [listenHost, setListenHost] = createSignal("");
  const [customCert, setCustomCert] = createSignal(false);
  const [cert, setCert] = createSignal("");
  const [key, setKey] = createSignal("");
  const [publicUrl, setPublicUrl] = createSignal("");
  const [where, setWhere] = createSignal<Where>("host");
  const [proxyIp, setProxyIp] = createSignal("");
  const [idle, setIdle] = createSignal(60);
  const [allowRoot, setAllowRoot] = createSignal(false);
  const [links, setLinks] = createSignal(true);
  const [passwords, setPasswords] = createSignal<"" | "always" | "never">("");
  const [guide, setGuide] = createSignal<Guide>("npm");
  const [catalogUrl, setCatalogUrl] = createSignal("");

  function fill(st: DuSettingsState) {
    const s = st.settings;
    const l = splitListen(s.listen || ":8443");
    setMode(s.behindProxy ? "proxy" : "direct");
    setPort(String(l.port));
    setListenHost(s.behindProxy ? "" : l.host);
    setCustomCert(!!s.tlsCert);
    setCert(s.tlsCert ?? "");
    setKey(s.tlsKey ?? "");
    setPublicUrl(s.publicUrl ?? "");
    const tp = s.trustedProxies ?? "";
    if (s.behindProxy) {
      if (tp.split(",").includes("docker")) setWhere("docker");
      else if (/^(127\.0\.0\.1|::1)(,(127\.0\.0\.1|::1))*$/.test(tp)) setWhere("host");
      else {
        setWhere("remote");
        setProxyIp(tp);
      }
    }
    setIdle(s.idleTimeoutMinutes || 60);
    setAllowRoot(!!s.allowRoot);
    setLinks(!s.noSignInLinks);
    setPasswords(s.passwordSignIn ?? "");
    setCatalogUrl(s.appCatalog ?? "");
  }

  async function load() {
    try {
      const st = await api.duSettings();
      setState(st);
      fill(st);
      setError("");
    } catch (e) {
      setError(errText(e));
    }
  }
  onSettled(() => {
    load();
  });

  const locked = (k: string) => !!state()?.locked?.includes(k);
  const bridge = () => state()?.dockerBridge || "172.17.0.1";
  const portNum = () => +port();

  /** what the form says, as a settings file */
  const draft = createMemo<DuSettings>(() => {
    const s: DuSettings = {};
    const p = portNum();
    if (mode() === "direct") {
      s.listen = joinListen(listenHost().trim(), p);
      if (customCert()) {
        s.tlsCert = cert().trim();
        s.tlsKey = key().trim();
      }
      if (publicUrl().trim()) s.publicUrl = publicUrl().trim().replace(/\/$/, "");
    } else {
      s.behindProxy = true;
      s.publicUrl = publicUrl().trim().replace(/\/$/, "");
      if (where() === "host") {
        s.listen = joinListen("127.0.0.1", p);
        s.trustedProxies = "127.0.0.1,::1";
      } else if (where() === "docker") {
        s.listen = joinListen(bridge(), p);
        s.trustedProxies = "docker";
      } else {
        s.listen = joinListen(listenHost().trim(), p);
        s.trustedProxies = proxyIp().replace(/\s+/g, "");
      }
    }
    if (idle() !== 60) s.idleTimeoutMinutes = idle();
    if (allowRoot()) s.allowRoot = true;
    if (!links()) s.noSignInLinks = true;
    if (passwords()) s.passwordSignIn = passwords() as "always" | "never";
    if (catalogUrl().trim()) s.appCatalog = catalogUrl().trim();
    return s;
  });

  /** the file as it is now, normalized like draft() */
  const current = createMemo<DuSettings | null>(() => {
    const st = state();
    if (!st) return null;
    const s: DuSettings = {};
    for (const [k, v] of Object.entries(st.settings)) if (v !== "" && v !== false && v !== 0 && v !== undefined) (s as any)[k] = v;
    if (!s.listen) s.listen = ":8443";
    if (s.idleTimeoutMinutes === 60) delete s.idleTimeoutMinutes;
    if (!s.behindProxy) delete s.trustedProxies;
    return s;
  });

  const changed = createMemo(() => {
    const a = draft();
    const b = current();
    if (!b) return false;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].some((k) => (a as any)[k] !== (b as any)[k]);
  });

  const problem = createMemo(() => {
    const p = portNum();
    if (!Number.isInteger(p) || p < 1 || p > 65535) return "Choose a port between 1 and 65535.";
    if ((mode() === "direct" || where() === "remote") && listenHost().trim() && !IP_RE.test(listenHost().trim()))
      return "The listen address must be an IP address.";
    if (mode() === "direct") {
      if (customCert() && (!cert().startsWith("/") || !key().startsWith("/"))) return "Give the full paths of the certificate and its key.";
      if (publicUrl().trim() && !/^https:\/\/[^/\s]+\/?$/.test(publicUrl().trim())) return "The public address looks like https://desktop.example.com.";
    } else {
      if (!/^https?:\/\/[^/\s]+\/?$/.test(publicUrl().trim())) return "Enter the address users open, like https://desktop.example.com.";
      if (where() === "remote") {
        if (!proxyIp().trim()) return "Enter the address of the proxy.";
        if (!proxyIp().split(",").every((x) => IP_RE.test(x.trim()))) return "Proxy addresses are IPs or ranges (CIDR), separated by commas.";
      }
    }
    if (catalogUrl().trim() && !/^https:\/\/\S+$/.test(catalogUrl().trim())) return "The app catalog is an https:// address (index.json).";
    return "";
  });

  const passwordHint = () => {
    if (passwords() === "always") return "Every account with a password can use it here.";
    if (passwords() === "never") return "Only passkeys and sign-in links.";
    switch (state()?.sshPassword) {
      case "yes": return "SSH accepts your password, so Desktop Ultra does too. Each account follows its own SSH rules.";
      case "no": return "SSH only takes your key, so Desktop Ultra refuses your password too. Each account follows its own SSH rules.";
      case "unknown": return "SSH's configuration can't be read, so passwords are refused (see the journal).";
      default: return "There is no SSH server here: every account with a password can use it.";
    }
  };

  const warnings = createMemo(() => {
    const w: string[] = [];
    if (mode() === "direct" && !customCert())
      w.push("With the self-signed certificate, browsers show a warning and passkeys are not available. A reverse proxy with a real certificate (Let's Encrypt) avoids both.");
    if (mode() === "proxy" && publicUrl().startsWith("http://"))
      w.push("Without https, sign-in cookies are not protected and passkeys won't work. Let the proxy serve https.");
    if (mode() === "proxy" && where() === "remote" && !listenHost().trim())
      w.push("Desktop Ultra will listen on every interface, but refuse everyone except the proxy. A firewall rule limiting the port to the proxy is still a good idea.");
    const ssh = state()?.sshPassword;
    if (!links() && (passwords() === "never" || (!passwords() && (ssh === "no" || ssh === "unknown"))))
      w.push("With password sign-in and sign-in links both off, only passkeys can sign in. Make sure you have one before you apply this.");
    if (passwords() === "always" && ssh === "no")
      w.push("SSH accepts no password from your account, but Desktop Ultra will: anyone who reaches it can try to guess one.");
    if (allowRoot()) w.push("Signing in as root gives full control without the administrative access step. Prefer an administrator account.");
    return w;
  });

  /** address to reach the desktop after the restart */
  const nextUrl = () => {
    const d = draft();
    if (d.publicUrl) return d.publicUrl;
    return `https://${location.hostname}${portNum() === 443 ? "" : `:${portNum()}`}`;
  };

  const upstream = () => {
    if (where() === "host") return `127.0.0.1:${portNum()}`;
    if (where() === "docker") return `${bridge()}:${portNum()}`;
    return `${listenHost().trim() || location.hostname}:${portNum()}`;
  };
  const domain = () => {
    try {
      return new URL(publicUrl().trim()).host || "desktop.example.com";
    } catch {
      return "desktop.example.com";
    }
  };

  const guideText = createMemo(() => {
    const up = upstream();
    const [h, p] = [up.slice(0, up.lastIndexOf(":")), up.slice(up.lastIndexOf(":") + 1)];
    switch (guide()) {
      case "npm":
        return [
          `Proxy Hosts › Add Proxy Host`,
          `  Domain Names           ${domain()}`,
          `  Scheme                 http`,
          `  Forward Hostname / IP  ${h}`,
          `  Forward Port           ${p}`,
          `  Websockets Support     on`,
          `  Block Common Exploits  on`,
          `SSL › Request a new certificate, Force SSL on, HTTP/2 on.`,
          ``,
          `Advanced › Custom Nginx Configuration (long sessions, large uploads):`,
          `  client_max_body_size 0;`,
          `  proxy_read_timeout 1h;`,
          `  proxy_send_timeout 1h;`,
          `  proxy_buffering off;`,
        ].join("\n");
      case "nginx":
        return `server {
    listen 443 ssl;
    http2 on;
    server_name ${domain()};
    # ssl_certificate / ssl_certificate_key: your certificate (e.g. certbot)

    client_max_body_size 0;

    location / {
        proxy_pass http://${up};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
        proxy_buffering off;
    }
}

# in the http { } block:
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}`;
      case "caddy":
        return `${domain()} {
    reverse_proxy ${up}
}`;
      case "traefik":
        return `http:
  routers:
    desktop-ultra:
      rule: Host(\`${domain()}\`)
      entryPoints: [websecure]
      service: desktop-ultra
      tls:
        certResolver: letsencrypt
  services:
    desktop-ultra:
      loadBalancer:
        servers:
          - url: http://${up}`;
    }
  });

  async function apply() {
    if (problem() || !changed()) return;
    const url = nextUrl();
    const same = new URL(url).origin === location.origin;
    const ok = await confirmAction(
      "Apply and restart Desktop Ultra?",
      `Every session closes (yours too); open windows and terminals end.\n\n` +
        (same ? `Sign in again, then confirm the change.` : `Then open ${url}, sign in and confirm the change.`) +
        `\nIf it isn't confirmed within 3 minutes, the previous settings come back on their own.`,
      "Apply and Restart"
    );
    if (!ok) return;
    setBusy(true);
    try {
      const res = await withAdmin(() => api.applyDuSettings(draft()));
      if (res) {
        setRestarting({ url, same });
        if (same) waitAndReload();
      }
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  /** wait for the restart, then reload: the sign-in screen comes back */
  function waitAndReload() {
    let down = false;
    const started = Date.now();
    const t = setInterval(async () => {
      try {
        const r = await fetch("/api/hello", { cache: "no-store" });
        if (r.ok && (down || Date.now() - started > 8000)) {
          clearInterval(t);
          location.reload();
        }
      } catch {
        down = true;
      }
    }, 1000);
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied");
    } catch {
      toast("Couldn't copy: select the text instead", "error");
    }
  }

  const canApply = () => !!state()?.unit && !state()?.dev;

  return (
    <div class="settings">
      <Show when={error()}>
        <div class="placeholder">{error()}</div>
      </Show>
      <Show when={state()}>
        {(st) => (
          <>
            <div class="settings-scroll">
              <Hero
                glyph={G.server}
                tone={st().pendingSeconds ? undefined : "ok"}
                title={`Desktop Ultra ${st().version}`}
                subtitle={`Reached at ${location.origin}${st().unit ? ` · runs as ${st().unit}` : ""}. Applying a change restarts it and signs everyone out.`}
              />
              <Show when={!canApply()}>
                <div class="banner">
                  <IconWarning size={15} />
                  <span>
                    Desktop Ultra isn't running as a systemd service here, so it can't restart itself: edit <code>{st().configPath}</code> and restart it by hand.
                  </span>
                </div>
              </Show>
              <Show when={st().locked?.length}>
                <div class="banner">
                  <IconWarning size={15} />
                  <span>
                    Some settings are set by command-line flags in the service ({st().unit || "unit"}) and can't be changed here. Remove the flags to manage them
                    from this app.
                  </span>
                </div>
              </Show>

              <Group title="Access">
                <Row label="How users reach this desktop" icon={G.globe}>
                  <div class="segmented segmented-text">
                    <button class={{ on: mode() === "direct" }} disabled={locked("behindProxy")} onClick={() => setMode("direct")}>
                      Directly
                    </button>
                    <button class={{ on: mode() === "proxy" }} disabled={locked("behindProxy")} onClick={() => setMode("proxy")}>
                      Through a reverse proxy
                    </button>
                  </div>
                </Row>

                <Show when={mode() === "proxy"}>
                  <Row label="Public address" hint="What users type in the browser. The proxy serves it with a certificate." icon={G.link}>
                    <TextInput value={publicUrl()} placeholder="https://desktop.example.com" disabled={locked("publicUrl")} onInput={setPublicUrl} />
                  </Row>
                  <Row label="The proxy runs" icon={G.layers}>
                    <select class="select" value={where()} disabled={locked("trustedProxies") || locked("listen")} onChange={(e) => setWhere(e.currentTarget.value as Where)}>
                      <option value="host">On this server (nginx, Caddy…)</option>
                      <option value="docker">In Docker on this server (Nginx Proxy Manager, Traefik…)</option>
                      <option value="remote">On another machine</option>
                    </select>
                  </Row>
                  <Show when={where() === "remote"}>
                    <Row label="Proxy address" hint="IP or range (CIDR); others are refused." icon={G.shield}>
                      <TextInput value={proxyIp()} mono placeholder="192.168.1.10" disabled={locked("trustedProxies")} onInput={setProxyIp} />
                    </Row>
                  </Show>
                </Show>

                <Row label="Port" icon={G.plug} hint={mode() === "proxy" ? `Desktop Ultra listens on ${upstream()} (plain HTTP, proxy only).` : "Users open https://this-server:port."}>
                  <TextInput value={port()} mono disabled={locked("listen")} onInput={(v) => setPort(v.replace(/\D/g, ""))} />
                </Row>

                <Show when={mode() === "direct"}>
                  <Row label="Certificate" icon={G.lock}>
                    <select class="select" value={customCert() ? "custom" : "self"} disabled={locked("tls")} onChange={(e) => setCustomCert(e.currentTarget.value === "custom")}>
                      <option value="self">Self-signed (made automatically)</option>
                      <option value="custom">My own certificate</option>
                    </select>
                  </Row>
                  <Show when={customCert()}>
                    <Row label="Certificate file" hint="Full chain, PEM." icon={G.file}>
                      <TextInput value={cert()} mono placeholder="/etc/letsencrypt/live/example.com/fullchain.pem" disabled={locked("tls")} onInput={setCert} />
                    </Row>
                    <Row label="Key file" icon={G.key}>
                      <TextInput value={key()} mono placeholder="/etc/letsencrypt/live/example.com/privkey.pem" disabled={locked("tls")} onInput={setKey} />
                    </Row>
                    <Row label="Public address" hint="Optional: the name the certificate is for. Used in sign-in links." icon={G.link}>
                      <TextInput value={publicUrl()} placeholder="https://desktop.example.com:8443" disabled={locked("publicUrl")} onInput={setPublicUrl} />
                    </Row>
                  </Show>
                </Show>
                <Show when={mode() === "direct" || where() === "remote"}>
                  <Row label="Listen on" hint="Empty: every network interface." icon={G.antenna}>
                    <TextInput value={listenHost()} mono placeholder="all interfaces" disabled={locked("listen")} onInput={setListenHost} />
                  </Row>
                </Show>
              </Group>

              <Show when={mode() === "proxy"}>
                <Group title="Proxy setup" note="Point the proxy at the address above with WebSockets on. Sign-in, terminals and uploads need nothing else.">
                  <div class="guide">
                    <div class="guide-bar">
                      <div class="segmented segmented-text">
                        <For each={[["npm", "Nginx Proxy Manager"], ["nginx", "nginx"], ["caddy", "Caddy"], ["traefik", "Traefik"]] as [Guide, string][]} keyed={(g) => g[0]}>
                          {(g) => (
                            <button class={{ on: guide() === g()[0] }} onClick={() => setGuide(g()[0])}>
                              {g()[1]}
                            </button>
                          )}
                        </For>
                      </div>
                      <span class="toolbar-spacer" />
                      <button class="btn btn-small" onClick={() => copy(guideText())}>
                        <IconCopy size={12} /> Copy
                      </button>
                    </div>
                    <pre class="guide-text">{guideText()}</pre>
                  </div>
                </Group>
              </Show>

              <Group title="Sessions">
                <Row label="Sign out after inactivity" icon={G.timer}>
                  <select class="select" value={String(idle())} disabled={locked("idleTimeoutMinutes")} onChange={(e) => setIdle(+e.currentTarget.value)}>
                    <For each={TIMEOUTS.includes(idle()) ? TIMEOUTS : [...TIMEOUTS, idle()].sort((a, b) => a - b)} keyed={(m) => m}>
                      {(m) => <option value={String(m())}>{timeoutLabel(m())}</option>}
                    </For>
                  </select>
                </Row>
                <Row label="Password sign-in" hint={passwordHint()} icon={G.key}>
                  <select class="select" value={passwords()} disabled={locked("passwordSignIn")} onChange={(e) => setPasswords(e.currentTarget.value as "" | "always" | "never")}>
                    <option value="">Like SSH</option>
                    <option value="always">Always</option>
                    <option value="never">Never</option>
                  </select>
                </Row>
                <Row label="Sign-in links" hint="desktop-ultra login over SSH, for accounts that don't sign in with a password." icon={G.terminal} tone={links() ? undefined : "off"}>
                  <Switch on={links()} onChange={setLinks} disabled={locked("noSignInLinks")} label="Sign-in links" />
                </Row>
                <Row label="Allow root to sign in" hint="Off is safer: sign in as yourself and unlock administrative access." icon={G.user} tone={allowRoot() ? undefined : "off"}>
                  <Switch on={allowRoot()} onChange={setAllowRoot} disabled={locked("allowRoot")} label="Allow root" />
                </Row>
              </Group>

              <Group title="Apps" note="The catalog lists community apps in Apps › Discover. Leave empty for none; apps can still be installed from an address or a folder.">
                <Row label="App catalog" hint="Address of an index.json (see docs/apps.md)." icon={G.grid}>
                  <TextInput value={catalogUrl()} mono placeholder="https://…/index.json" disabled={locked("appCatalog")} onInput={setCatalogUrl} />
                </Row>
              </Group>

              <For each={warnings()} keyed={(w) => w}>
                {(w) => (
                  <div class="banner settings-warn">
                    <IconWarning size={15} />
                    <span>{w()}</span>
                  </div>
                )}
              </For>

              <p class="settings-foot muted">
                Settings file: {st().configPath}
              </p>
            </div>

            <footer class="settings-bar">
              <span class={["settings-problem", { muted: !problem() }]}>{problem() || (changed() ? `After the restart: ${nextUrl()}` : "No changes")}</span>
              <span class="toolbar-spacer" />
              <button class="btn" disabled={!changed() || busy()} onClick={() => fill(st())}>
                Revert
              </button>
              <button class="btn btn-primary" disabled={!changed() || !!problem() || busy() || !canApply()} onClick={apply}>
                {busy() ? "Applying…" : "Apply…"}
              </button>
            </footer>
          </>
        )}
      </Show>

      <Show when={restarting()}>
        {(r) => (
          <div class="modal-backdrop restart-backdrop">
            <div class="modal">
              <div class="spinner" />
              <h3>Desktop Ultra is restarting…</h3>
              <Show
                when={r().same}
                fallback={
                  <p class="modal-msg">
                    Open the new address, sign in and confirm within 3 minutes:
                    <br />
                    <a href={r().url} target="_blank" rel="noopener">
                      {r().url}
                    </a>
                    <br />
                    <br />
                    If it can't be reached, nothing to do: the previous settings come back on their own and this address works again.
                  </p>
                }
              >
                <p class="modal-msg">This page reloads once it's back. Sign in again, then confirm the change.</p>
              </Show>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}

/** Shown after sign-in while a settings change waits for confirmation. */
export function PendingSettingsHost(props: { user: string }) {
  const [left, setLeft] = createSignal(0);
  const [busy, setBusy] = createSignal(false);
  onSettled(() => {
    let t: ReturnType<typeof setInterval> | undefined;
    api.duSettings().then(
      (st) => {
        if (!st.pendingSeconds || (st.pendingBy && st.pendingBy !== props.user && props.user !== "root")) return;
        setLeft(st.pendingSeconds);
        t = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
      },
      () => {}
    );
    return () => t && clearInterval(t);
  });

  async function answer(keep: boolean) {
    setBusy(true);
    try {
      await api.confirmDuSettings(keep);
      if (keep) {
        toast("Settings kept");
        setLeft(0);
      } else {
        setLeft(0);
        toast("Restoring the previous settings…");
      }
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Show when={left() > 0}>
      <div class="modal-backdrop">
        <div class="modal">
          <div class="modal-icon">?</div>
          <h3>Keep these settings?</h3>
          <p class="modal-msg">
            Desktop Ultra restarted with new settings. Without an answer, the previous ones come back in {Math.floor(left() / 60)}:{String(left() % 60).padStart(2, "0")}.
          </p>
          <div class="modal-actions">
            <button class="btn" disabled={busy()} onClick={() => answer(false)}>
              Revert
            </button>
            <button class="btn btn-primary" disabled={busy()} onClick={() => answer(true)}>
              Keep
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}
