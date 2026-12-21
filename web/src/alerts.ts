// Server alerts: what needs looking at (a disk filling up, a failed service,
// security updates). Each one is announced once, then stays in the menu bar
// until the problem is gone.
import { createSignal } from "solid-js";
import { api, type Filesystem } from "./api";
import { launch } from "./apps/registry";
import type { AppId } from "./wm/store";
import { updatesInfo } from "./packages";
import { toast } from "./ui/overlays";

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

const FULL = 0.9;
const CRITICAL = 0.97;
// memory and pseudo filesystems: full means nothing there
const SKIP_FS = new Set(["tmpfs", "devtmpfs", "squashfs", "overlay", "ramfs", "efivarfs", "iso9660"]);

function diskAlerts(fss: Filesystem[]): Alert[] {
  const out: Alert[] = [];
  for (const f of fss) {
    if (f.readOnly || !f.size || SKIP_FS.has(f.type)) continue;
    const used = f.used / f.size;
    if (used < FULL) continue;
    out.push({
      id: `disk:${f.mount}`,
      text: `“${f.mount}” is ${Math.floor(used * 100)}% full`,
      app: "disks",
      props: { usage: f.mount },
      critical: used >= CRITICAL,
    });
  }
  return out;
}

async function check() {
  const [disks, services] = await Promise.all([api.disks().catch(() => null), api.services().catch(() => null)]);
  const next: Alert[] = [];
  if (disks) next.push(...diskAlerts(disks.filesystems));
  for (const s of services?.services ?? []) {
    if (s.active === "failed") next.push({ id: `service:${s.name}`, text: `${s.name.replace(/\.service$/, "")} failed`, app: "services", props: { unit: s.name }, critical: true });
  }
  const up = updatesInfo();
  const security = up?.updates.filter((u) => u.security).length ?? 0;
  if (security) next.push({ id: "updates:security", text: `${security} security update${security > 1 ? "s" : ""} to install`, app: "updates" });
  if (up?.rebootRequired) next.push({ id: "updates:reboot", text: "Restart the server to finish updating", app: "updates" });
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
  const text = one ? one.text : `${fresh.length} things need your attention: see Alerts in the menu bar.`;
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
  if ((await Notification.requestPermission()) === "granted") toast("You'll be notified even when this tab is in the background.");
}

let timer: ReturnType<typeof setInterval> | undefined;

export function watchAlerts() {
  if (timer) return;
  setTimeout(check, 8000); // after watchUpdates has loaded the updates
  timer = setInterval(check, 2 * 60 * 1000);
}
