// App-wide client state (client-only SPA: module scope is fine).
import { requestedLocale, resolveLocale, t, type LanguagePref } from "./i18n";
import { createEffect, createMemo, createRoot, createSignal, createStore, snapshot } from "solid-js";
import { api, type SessionInfo } from "./api";
import { clockFrom } from "./clock";

/** undefined = still checking, null = logged out. */
export const [session, setSession] = createSignal<SessionInfo | null | undefined>(undefined);

export const homeDir = () => session()?.user.home ?? "/";
/** token of a sign-in link (desktop-ultra login) being opened */
export const [linkToken, setLinkToken] = createSignal<string | null>(null);
export const trashDir = () => `${homeDir()}/.local/share/Trash/files`;

/** File clipboard, shared by the desktop and every Files window. */
export const [clipboard, setClipboard] = createSignal<{ mode: "copy" | "cut"; paths: string[] } | null>(null);

/**
 * "Files changed" notifications: after every file operation the desktop,
 * the Files windows and the Dock's trash reload. This is an event, not
 * state, so it is a plain listener set (callbacks run outside any reactive
 * scope and may read signals freely). Bursts are coalesced.
 */
const fsListeners = new Set<() => void>();
let fsTimer = 0;
export function onFsChange(cb: () => void) {
  fsListeners.add(cb);
  return () => fsListeners.delete(cb);
}
export function bumpFs() {
  clearTimeout(fsTimer);
  fsTimer = window.setTimeout(() => fsListeners.forEach((cb) => cb()), 30);
}

// ---------- preferences (saved in ~/.config/desktop-ultra/*.json) ----------

export type Theme = "auto" | "light" | "dark";

export interface UiPrefs {
  theme: Theme;
  /** accent color name (ACCENTS), or a color of one's own as #rrggbb */
  accent: string;
  /** built-in wallpaper id, or "custom:<path>" */
  wallpaper: string;
  /** pictures the user added as wallpapers */
  customWallpapers: string[];
  dockMagnify: boolean;
  /** icon size in the Dock, in pixels */
  dockSize: number;
  clock24: boolean;
  clockSeconds: boolean;
  clockDate: boolean;
  weekStart: WeekStart;
  /** Terminal's text size, in pixels */
  termFontSize: number;
  language: LanguagePref;
  /** reopen the windows, and their unsaved text, at sign-in and after a reload */
  restoreWindows: boolean;
}

export type WeekStart = "auto" | "sunday" | "monday" | "saturday";

export interface DesktopPrefs {
  /** icon positions by key: file name in home, or "app:<id>" */
  positions: Record<string, { x: number; y: number }>;
  /** app shortcuts placed on the desktop */
  apps: string[];
}

const defaultUi: UiPrefs = {
  theme: "auto",
  accent: "violet",
  wallpaper: "aurora",
  customWallpapers: [],
  dockMagnify: true,
  dockSize: 50,
  clock24: /^h2/.test(new Intl.DateTimeFormat(navigator.language, { hour: "numeric" }).resolvedOptions().hourCycle ?? ""),
  clockSeconds: false,
  clockDate: true,
  weekStart: "auto",
  termFontSize: 13,
  language: "auto",
  restoreWindows: true,
};
const defaultDesktop: DesktopPrefs = { positions: {}, apps: [] };

// The sign-in screen comes before the preferences can be read (they're the
// account's, on the server): the browser keeps a copy of how things look.
const LOOK_KEY = "desktop-ultra.look";
const LOOK_KEYS = ["theme", "accent", "wallpaper", "clock24", "clockSeconds", "language"] as const;

function cachedLook(): Partial<UiPrefs> {
  try {
    const saved = JSON.parse(localStorage.getItem(LOOK_KEY) ?? "{}");
    const look: Record<string, unknown> = {};
    for (const k of LOOK_KEYS) if (typeof saved[k] === typeof defaultUi[k]) look[k] = saved[k];
    return look as Partial<UiPrefs>;
  } catch {
    return {};
  }
}

function rememberLook(p: UiPrefs) {
  const look: Record<string, unknown> = {};
  for (const k of LOOK_KEYS) look[k] = p[k];
  try {
    localStorage.setItem(LOOK_KEY, JSON.stringify(look));
  } catch {
    /* storage disabled: the sign-in screen uses the defaults */
  }
}

export const [uiPrefs, setUiPrefs] = createStore<UiPrefs>({ ...defaultUi, ...cachedLook() });
clockFrom(() => uiPrefs.clock24);
export const [desktopPrefs, setDesktopPrefs] = createStore<DesktopPrefs>({ positions: {}, apps: [] });
export const [prefsLoaded, setPrefsLoaded] = createSignal(false);

export async function loadPrefs() {
  const [ui, desk] = await Promise.all([
    api.getPref<Partial<UiPrefs>>("ui").catch((): Record<string, never> => ({})),
    api.getPref<Partial<DesktopPrefs>>("desktop").catch((): Record<string, never> => ({})),
  ]);
  const merged = { ...defaultUi, ...ui };
  rememberLook(merged);
  // chosen on another device, or in another browser than this one
  if (resolveLocale(merged.language) !== requestedLocale()) return location.reload();
  setUiPrefs(() => merged);
  setDesktopPrefs(() => ({
    positions: { ...(desk.positions ?? {}) },
    apps: [...(desk.apps ?? defaultDesktop.apps)],
  }));
  setPrefsLoaded(true);
}

// Debounced save. Runs after the batched store writes have landed.
const timers: Record<string, number> = {};
function save(name: string, value: () => unknown) {
  clearTimeout(timers[name]);
  timers[name] = window.setTimeout(() => {
    api.putPref(name, value()).catch(() => {});
  }, 400);
}
export const saveUiPrefs = () =>
  save("ui", () => {
    const p = snapshot(uiPrefs);
    rememberLook(p);
    return p;
  });
export const saveDesktopPrefs = () => save("desktop", () => snapshot(desktopPrefs));

export async function setLanguage(language: LanguagePref) {
  setUiPrefs((p) => {
    p.language = language;
  });
  clearTimeout(timers.ui);
  const p = { ...snapshot(uiPrefs), language };
  rememberLook(p);
  await api.putPref("ui", p).catch(() => {});
  if (resolveLocale(language) !== requestedLocale()) location.reload();
}

export function setTheme(theme: Theme) {
  setUiPrefs((p) => {
    p.theme = theme;
  });
  saveUiPrefs();
}

export function setUiPref<K extends keyof UiPrefs>(key: K, value: UiPrefs[K]) {
  setUiPrefs((p) => {
    p[key] = value;
  });
  saveUiPrefs();
}

export function setWallpaper(id: string) {
  setUiPrefs((p) => {
    p.wallpaper = id;
  });
  saveUiPrefs();
}

const media = window.matchMedia("(prefers-color-scheme: dark)");
const [systemDark, setSystemDark] = createSignal(media.matches);
media.addEventListener("change", (e) => setSystemDark(e.matches));

export const darkMode = createRoot(() =>
  createMemo(() => (uiPrefs.theme === "auto" ? systemDark() : uiPrefs.theme === "dark"))
);

/** Accent colors: the first is the default (and keeps the theme's own shades). */
export const ACCENTS: Record<string, { name: string; color: string }> = {
  violet: { name: t("accents.violet"), color: "#6c4cf5" },
  blue: { name: t("accents.blue"), color: "#0a84ff" },
  teal: { name: t("accents.teal"), color: "#14a8a0" },
  green: { name: t("accents.green"), color: "#28a745" },
  yellow: { name: t("accents.yellow"), color: "#d9a400" },
  orange: { name: t("accents.orange"), color: "#f57c00" },
  red: { name: t("accents.red"), color: "#e5342b" },
  pink: { name: t("accents.pink"), color: "#e0408f" },
  graphite: { name: t("accents.graphite"), color: "#7a7d85" },
};

const HEX = /^#[0-9a-f]{6}$/i;

/** the accent's color, for a name or a color of one's own */
export function accentHex(accent = uiPrefs.accent): string {
  return ACCENTS[accent]?.color ?? (HEX.test(accent) ? accent : ACCENTS.violet.color);
}

export const accentName = (accent = uiPrefs.accent) => ACCENTS[accent]?.name ?? (HEX.test(accent) ? t("accents.custom") : ACCENTS.violet.name);

createRoot(() => {
  createEffect(
    () => darkMode(),
    (dark) => {
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    }
  );
  createEffect(
    () => uiPrefs.accent,
    (accent) => {
      const st = document.documentElement.style;
      const c = ACCENTS[accent]?.color ?? (HEX.test(accent) ? accent : undefined);
      const vars = ["--accent", "--accent-hover", "--accent-soft", "--accent-ring", "--accent-grad"];
      if (!c || accent === "violet") return vars.forEach((v) => st.removeProperty(v));
      st.setProperty("--accent", c);
      st.setProperty("--accent-hover", `color-mix(in srgb, ${c} 85%, black)`);
      st.setProperty("--accent-soft", `color-mix(in srgb, ${c} 16%, transparent)`);
      st.setProperty("--accent-ring", `color-mix(in srgb, ${c} 34%, transparent)`);
      st.setProperty("--accent-grad", `linear-gradient(135deg, color-mix(in srgb, ${c} 75%, white), color-mix(in srgb, ${c} 88%, black))`);
    }
  );
});

export function regionWeekStart(): number {
  try {
    const loc = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const first = (loc.getWeekInfo?.() ?? loc.weekInfo)?.firstDay; // 1 Monday … 7 Sunday
    if (first) return first % 7;
  } catch {
    /* an unknown language tag */
  }
  return /-(US|CA|MX|BR|JP|KR|IL|PH)$/i.test(navigator.language) ? 0 : 1;
}

/** 0 Sunday … 6 Saturday */
export function weekStartDay(): number {
  const w = uiPrefs.weekStart;
  return w === "sunday" ? 0 : w === "monday" ? 1 : w === "saturday" ? 6 : regionWeekStart();
}
