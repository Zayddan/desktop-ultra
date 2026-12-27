// The open windows, saved on the server so a reload, or another computer,
// comes back to them. Untouched for SESSION_TTL: the desktop starts empty.
import { createEffect, createSignal, onSettled } from "solid-js";
import { api } from "../api";
import { apps } from "../apps/registry";
import { savedWindows } from "../saved";
import { prefsLoaded, uiPrefs } from "../state";
import { restoreWindows, windows, windowsSnapshot, type SavedWindow } from "./store";

const PREF = "session";
const SESSION_TTL = 7 * 24 * 3600_000;

interface Saved {
  saved?: number;
  windows?: unknown;
}

// not reopened: a command meant to run once
const ONCE = ["run", "select", "search"];

function snapshot(): SavedWindow[] {
  return windowsSnapshot().map((w) => {
    const props = { ...w.props };
    for (const k of ONCE) delete props[k];
    return { ...w, props: JSON.parse(JSON.stringify(props)) };
  });
}

/** A random name for what a window keeps on the server (shell, draft). */
export function newKey() {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** In the desktop's body: reopens the saved windows, then keeps saving them,
 *  unless Settings says not to. Signing out unmounts the desktop, so the
 *  empty desktop is not saved. */
export function useSession() {
  const [saved, setSaved] = createSignal<Saved | null>(null);
  const [ready, setReady] = createSignal(false);
  let stopped = false;
  let timer = 0;
  let last = "";

  // the setting comes with the other preferences
  createEffect(
    () => (!ready() && prefsLoaded() ? saved() : null),
    (s) => {
      if (!s) return;
      const list = savedWindows(s.windows, (app) => Object.hasOwn(apps, app));
      if (uiPrefs.restoreWindows && s.saved && Date.now() - s.saved < SESSION_TTL && list.length) restoreWindows(list, windows.length === 0);
      setReady(true);
    }
  );

  createEffect(
    () => (!ready() ? "" : uiPrefs.restoreWindows ? JSON.stringify(snapshot()) : "off"),
    (snap) => {
      if (!snap || snap === last) return;
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        last = snap;
        api.putPref(PREF, snap === "off" ? {} : { saved: Date.now(), windows: JSON.parse(snap) }).catch(() => {});
      }, 1000);
    }
  );

  onSettled(() => {
    api.getPref<Saved>(PREF).then(
      (s) => !stopped && setSaved(s),
      () => !stopped && setSaved({})
    );
    // also when nothing moved: the session was used, so it doesn't expire
    const onHide = () => {
      if (!ready() || stopped || !uiPrefs.restoreWindows) return;
      clearTimeout(timer);
      api.putPrefNow(PREF, { saved: Date.now(), windows: snapshot() });
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("pagehide", onHide);
    };
  });
}
