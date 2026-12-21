// Server alerts: what needs looking at (a disk filling up, a failed service,
// security updates), found by the server even when no one is signed in. Each
// one is announced once, then stays in the menu bar until the problem is gone.
import { createSignal } from "solid-js";
import { api, type ServerAlert } from "./api";
import { launch } from "./apps/registry";
import type { AppId } from "./wm/store";
import { toast } from "./ui/overlays";
import { hasText, t } from "./i18n";

/** the alert in the interface's language, when the server gave its code */
export const alertText = (a: ServerAlert) => (a.code && hasText(`alertText.${a.code}`) ? t(`alertText.${a.code}`, a.args) : a.text);

export interface Alert {
  /** the same for as long as the problem lasts */
  id: string;
  text: string;
  app: AppId;
  props?: Record<string, unknown>;
  critical?: boolean;
}

const [list, setList] = createSignal<Alert[]>([]);
export const alerts = list;

async function check() {
  const st = await api.alertsState().catch(() => null);
  // the server has just started and not looked yet
  if (!st?.checked) return void setTimeout(check, 20_000);
  const next = st.alerts.map((a) => ({ ...a, app: a.app as AppId }));
  announce(next);
  setList(next);
}

const SEEN = "du-alerts-seen";

// a reload or another tab doesn't announce the same problem again
function announce(next: Alert[]) {
  let seen: string[] = [];
  try {
    seen = JSON.parse(localStorage.getItem(SEEN) ?? "[]");
  } catch {}
  const fresh = next.filter((a) => !seen.includes(a.id));
  localStorage.setItem(SEEN, JSON.stringify(next.map((a) => a.id)));
  if (!fresh.length) return;
  // several at once (often the first time): one message, the list is in the menu bar
  const one = fresh.length === 1 ? fresh[0] : null;
  const text = one ? alertText(one) : t("alerts.several", { count: fresh.length });
  if (document.visibilityState === "hidden" && "Notification" in window && Notification.permission === "granted") {
    const n = new Notification("Desktop Ultra", { body: text, tag: one?.id ?? "alerts" });
    n.onclick = () => {
      window.focus();
      if (one) openAlert(one);
      n.close();
    };
  } else toast(text, fresh.some((a) => a.critical) ? "error" : "info");
}

export const openAlert = (a: Alert) => launch(a.app, a.props ?? {});

export const canAskNotifications = () => "Notification" in window && Notification.permission === "default";

export async function askNotifications() {
  if ((await Notification.requestPermission()) === "granted") toast(t("alerts.background"));
}

let timer: ReturnType<typeof setInterval> | undefined;

export function watchAlerts() {
  if (timer) return;
  setTimeout(check, 3000);
  timer = setInterval(check, 2 * 60 * 1000);
}
