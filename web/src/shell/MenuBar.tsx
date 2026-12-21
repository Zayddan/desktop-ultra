import { setEditingWidgets } from "../widgets";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api } from "../api";
import { apps, launch } from "../apps/registry";
import { newFolder, newTextFile, pickAndUpload, uploading } from "../fileops";
import { darkMode, homeDir, session, setSession, setTheme, setWallpaper, uiPrefs, setUiPrefs, saveUiPrefs, type Theme } from "../state";
import { IconAuto, IconMoon, IconSearch, IconSliders, IconSun, IconUnlock, IconWarning, LogoMark } from "../ui/icons";
import { alerts, askNotifications, canAskNotifications, openAlert } from "../alerts";
import { openPasskeys } from "../passkeys";
import { adminStatus, adminUnlocked, lockAdmin, requestAdmin } from "../admin";
import { closeMenu, confirmAction, menuOpen, openMenuAt, type MenuItem } from "../ui/overlays";
import {
  activeId, bringAllToFront, closeAllWindows, focusWindow, minimizeWindow, requestClose, toggleMaximize, windows,
  windowsOf, windowTitle, type WinState,
} from "../wm/store";
import { textEditItems, windowMenus, type AppMenu } from "../wm/menus";
import { appOfWindow } from "../applist";
import { showAbout } from "../ui/aboutapp";
import { goItems } from "./go";
import { openSpotlight } from "./Spotlight";
import { customId, wallpaperClass, wallpaperName, wallpaperStyle, WALLPAPERS } from "./wallpapers";

export async function logout() {
  try {
    await api.logout();
  } catch {}
  closeAllWindows();
  setSession(null);
}

const dateFmt = new Intl.DateTimeFormat("en", { weekday: "short", month: "short", day: "numeric" });

/** The menu bar clock, as set in Settings > Date & Time. */
function Clock() {
  const [now, setNow] = createSignal(new Date());
  const timeFmt = createMemo(
    () =>
      new Intl.DateTimeFormat("en", {
        hour: uiPrefs.clock24 ? "2-digit" : "numeric",
        minute: "2-digit",
        second: uiPrefs.clockSeconds ? "2-digit" : undefined,
        hourCycle: uiPrefs.clock24 ? "h23" : "h12",
      })
  );
  onSettled(() => {
    // tick on the second when seconds are shown, else every few seconds
    let t = 0;
    const tick = () => {
      setNow(new Date());
      t = window.setTimeout(tick, uiPrefs.clockSeconds ? 1000 - (Date.now() % 1000) : 5000);
    };
    tick();
    return () => clearTimeout(t);
  });
  return (
    <span class="mb-clock" title={now().toLocaleString("en")}>
      <Show when={uiPrefs.clockDate}>
        {dateFmt.format(now())}&nbsp;&nbsp;
      </Show>
      {timeFmt().format(now())}
    </span>
  );
}

function ControlCenter(props: { onClose: () => void }) {
  onSettled(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest(".control-center") && !t.closest(".mb-cc")) props.onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  });
  const themes: { id: Theme; label: string; icon: () => any }[] = [
    { id: "light", label: "Light", icon: () => <IconSun size={18} /> },
    { id: "dark", label: "Dark", icon: () => <IconMoon size={18} /> },
    { id: "auto", label: "Auto", icon: () => <IconAuto size={18} /> },
  ];
  return (
    <div class="control-center">
      <div class="cc-tile">
        <div class="cc-title">Appearance</div>
        <div class="cc-themes">
          <For each={themes}>
            {(t) => (
              <button class={["cc-theme", { on: uiPrefs.theme === t.id }]} onClick={() => setTheme(t.id)}>
                <span class="cc-theme-icon">{t.icon()}</span>
                <span>{t.label}</span>
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="cc-tile">
        <div class="cc-title">Wallpaper</div>
        <div class="cc-wallpapers">
          <For each={[...WALLPAPERS.map((w) => w.id as string), ...uiPrefs.customWallpapers.map(customId)]}>
            {(id) => (
              <button class={["cc-wp", wallpaperClass(id), { on: uiPrefs.wallpaper === id }]} title={wallpaperName(id)} onClick={() => setWallpaper(id)}>
                <span class="wallpaper" style={wallpaperStyle(id)} />
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="cc-tile cc-row">
        <span>Dock magnification</span>
        <button
          class={["switch", { on: uiPrefs.dockMagnify }]}
          role="switch"
          aria-checked={uiPrefs.dockMagnify ? "true" : "false"}
          onClick={() => {
            setUiPrefs((p) => {
              p.dockMagnify = !p.dockMagnify;
            });
            saveUiPrefs();
          }}
        >
          <span />
        </button>
      </div>
    </div>
  );
}

const SHORTCUTS = [
  ["Search apps and files", "Ctrl Space  ·  Ctrl K"],
  ["Open selection", "Enter  ·  double-click"],
  ["Rename", "F2"],
  ["Move to Trash", "Delete"],
  ["Delete immediately", "Shift Delete"],
  ["Copy / Cut / Paste files", "Ctrl C / X / V"],
  ["Select all", "Ctrl A"],
  ["Go to enclosing folder", "Backspace"],
  ["Back / Forward", "Alt ← / Alt →"],
  ["Show hidden files", "Ctrl H"],
  ["Save (Text Editor)", "Ctrl S"],
  ["Copy instead of move while dragging", "hold Alt"],
];

export default function MenuBar() {
  const [cc, setCc] = createSignal(false);
  const [openKey, setOpenKey] = createSignal<string | null>(null);

  const active = () => windows.find((w) => w.id === activeId());
  const appName = () => {
    const w = active();
    if (!w) return "Desktop";
    return appOfWindow(w)?.name ?? (w.app === "app" ? String(w.props.name ?? "App") : apps[w.app].name);
  };

  const fullscreen = () => !!document.fullscreenElement;
  const toggleFullscreen = () => (fullscreen() ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});

  /** Windows of the same app as w (for an installed app: of the same app). */
  const siblings = (w: WinState) => appOfWindow(w)?.windows() ?? windowsOf(w.app);

  const appMenu = (): AppMenu => ({
    label: appName(),
    items: () => {
      const w = active();
      const name = appName();
      if (!w) {
        return [
          { label: "About This Server", action: () => launch("about") },
          "separator",
          { label: "Settings…", action: () => launch("settings") },
          { label: "Apps…", action: () => launch("apps") },
        ];
      }
      const about = appOfWindow(w);
      return [
        // About This Server is already an about window
        ...(about && w.app !== "about" ? ([{ label: `About ${name}`, action: () => showAbout(about) }, "separator"] as MenuItem[]) : []),
        { label: `Hide ${name}`, action: () => siblings(w).forEach((x) => minimizeWindow(x.id)) },
        { label: "Hide Others", disabled: windows.length < 2, action: () => windows.forEach((x) => !siblings(w).includes(x) && !x.minimized && minimizeWindow(x.id)) },
        "separator",
        { label: `Quit ${name}`, action: () => siblings(w).forEach((x) => requestClose(x.id)) },
      ];
    },
  });

  /** The desktop's own menus, when no window is in front (like the Finder). */
  const desktopMenus = (): AppMenu[] => [
    {
      label: "File",
      items: () => [
        { label: "New Files Window", action: () => launch("files", { path: homeDir() }) },
        { label: "New Folder", action: () => newFolder(homeDir()) },
        { label: "New Text File", action: () => newTextFile(homeDir()) },
        "separator",
        { label: "New Terminal Window", action: () => launch("terminal") },
        { label: "New Text Document", action: () => launch("editor") },
        "separator",
        { label: "Upload Files to Desktop…", action: () => pickAndUpload(homeDir()) },
      ],
    },
    {
      label: "View",
      items: () => [
        { label: fullscreen() ? "Exit Full Screen" : "Enter Full Screen", action: toggleFullscreen },
        "separator",
        {
          label: "Appearance",
          submenu: [
            { label: "Light", checked: uiPrefs.theme === "light", action: () => setTheme("light") },
            { label: "Dark", checked: uiPrefs.theme === "dark", action: () => setTheme("dark") },
            { label: "Automatic", checked: uiPrefs.theme === "auto", action: () => setTheme("auto") },
          ],
        },
        { label: "Wallpaper", submenu: WALLPAPERS.map((w) => ({ label: w.name, checked: uiPrefs.wallpaper === w.id, action: () => setWallpaper(w.id) })) },
        "separator",
        { label: "Edit Widgets…", action: () => setEditingWidgets(true) },
      ],
    },
    { label: "Go", items: () => goItems((p) => launch("files", { path: p })) },
  ];

  /** Default menus for an app that doesn't provide its own. */
  const defaultMenus = (w: WinState): AppMenu[] => [
    ...(apps[w.app].single || w.app === "app" ? [] : [{ label: "File", items: () => [{ label: `New ${apps[w.app].name} Window`, action: () => launch(w.app) }] as MenuItem[] }]),
    // apps in a frame (Code, installed apps) handle editing themselves
    ...(w.app === "code" || w.app === "app" ? [] : [{ label: "Edit", items: textEditItems }]),
  ];

  const windowMenu = (): AppMenu => ({
    label: "Window",
    items: () => {
      const w = active();
      const list: MenuItem[] = [
        { label: "Minimize", disabled: !w, action: () => w && minimizeWindow(w.id) },
        { label: "Zoom", disabled: !w, action: () => w && toggleMaximize(w.id) },
        "separator",
        { label: "Bring All to Front", disabled: !windows.length, action: bringAllToFront },
        { label: "Show Desktop", disabled: !windows.length, action: () => windows.forEach((x) => !x.minimized && minimizeWindow(x.id)) },
      ];
      if (windows.length) list.push("separator");
      for (const x of windows) list.push({ label: windowTitle(x), checked: x.id === activeId(), action: () => focusWindow(x.id) });
      return list;
    },
  });

  const helpMenu: AppMenu = {
    label: "Help",
    items: () => [
      { label: "Keyboard Shortcuts", action: () => confirmAction("Keyboard Shortcuts", SHORTCUTS.map(([a, k]) => `${a}\u2003${k}`).join("\n"), "Done") },
      { label: "About This Server", action: () => launch("about") },
    ],
  };

  /** What every app's menus have, whether it wrote them or not: Close Window
   *  (in File, or a File menu of its own) and Full Screen (in View). */
  const withStandard = (w: WinState, own: AppMenu[]): AppMenu[] => {
    const has = (m: AppMenu, label: string) => m.items().some((it) => typeof it === "object" && "label" in it && it.label === label);
    const fs = (): MenuItem => ({ label: fullscreen() ? "Exit Full Screen" : "Enter Full Screen", action: toggleFullscreen });
    const close: MenuItem = { label: "Close Window", action: () => requestClose(w.id) };
    const out = own.map((m) =>
      m.label === "View" && !has(m, "Enter Full Screen") && !has(m, "Exit Full Screen")
        ? { ...m, items: () => [...m.items(), "separator" as const, fs()] }
        : m
    );
    if (!out.some((m) => has(m, "Close Window"))) {
      const i = out.findIndex((m) => m.label === "File");
      if (i < 0) out.unshift({ label: "File", items: () => [close] });
      else {
        const file = out[i];
        out[i] = { ...file, items: () => [...file.items(), "separator", close] };
      }
    }
    if (!out.some((m) => m.label === "View")) {
      const at = out.findIndex((m) => m.label !== "File" && m.label !== "Edit");
      out.splice(at < 0 ? out.length : at, 0, { label: "View", items: () => [fs()] });
    }
    return out;
  };

  const menus = (): (AppMenu & { key: string; bold?: boolean })[] => {
    const w = active();
    const own = w ? withStandard(w, windowMenus(w.id) ?? defaultMenus(w)) : desktopMenus();
    return [
      { ...appMenu(), key: "app", bold: true },
      ...own.map((m) => ({ ...m, key: m.label })),
      { ...windowMenu(), key: "Window" },
      { ...helpMenu, key: "Help" },
    ];
  };

  const logoItems = (): MenuItem[] => [
    { label: "About This Server", action: () => launch("about") },
    { label: "Settings…", action: () => launch("settings") },
    { label: "Apps…", action: () => launch("apps") },
    "separator",
    { label: "Search…", action: openSpotlight, hint: "Ctrl Space" },
    { label: darkMode() ? "Switch to Light Mode" : "Switch to Dark Mode", action: () => setTheme(darkMode() ? "light" : "dark") },
    "separator",
    ...(adminStatus().root
      ? []
      : adminUnlocked()
        ? [{ label: "Lock Administrative Access", action: lockAdmin }]
        : [{ label: "Unlock Administrative Access…", action: () => void requestAdmin() }]),
    { label: "Passkeys…", action: openPasskeys },
    { label: `Log Out ${session()?.user.name ?? ""}…`, action: async () => (await confirmAction("Are you sure you want to log out?", "All windows will be closed and running terminal sessions ended.", "Log Out")) && logout() },
  ];

  function open(key: string, anchor: HTMLElement, items: MenuItem[]) {
    if (openKey() === key && menuOpen()) {
      closeMenu();
      return;
    }
    setOpenKey(key);
    anchor.classList.add("open");
    openMenuAt(anchor, items, () => {
      anchor.classList.remove("open");
      setOpenKey((k) => (k === key ? null : k));
    });
  }

  /** While a menu is open, hovering another title switches to it. */
  function hover(key: string, anchor: HTMLElement, items: () => MenuItem[]) {
    if (openKey() && openKey() !== key && menuOpen()) {
      closeMenu();
      open(key, anchor, items());
    }
  }

  return (
    <header class="menubar" onContextMenu={(e) => e.preventDefault()}>
      <div class="mb-left">
        <button
          class="mb-item mb-logo"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => open("logo", e.currentTarget, logoItems())}
          onPointerEnter={(e) => hover("logo", e.currentTarget, logoItems)}
          aria-label="Main menu"
        >
          <LogoMark size={15} />
        </button>
        <For each={menus()} keyed={(m) => m.key}>
          {(m) => (
            <button
              class={["mb-item", { bold: !!m().bold }]}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => open(m().key, e.currentTarget, m().items())}
              onPointerEnter={(e) => hover(m().key, e.currentTarget, m().items)}
            >
              {m().label}
            </button>
          )}
        </For>
      </div>
      <div class="mb-right">
        <Show when={uploading()}>
          {(u) => (
            <span class="mb-upload" title="Uploading">
              <span class="mb-upload-ring" style={{ "--p": `${u().total ? (u().loaded / u().total) * 100 : 0}` }} />
              {u().count} file{u().count > 1 ? "s" : ""}
            </span>
          )}
        </Show>
        <Show when={adminUnlocked() && !adminStatus().root}>
          <button
            class="mb-item mb-admin"
            title="Administrative access is unlocked"
            onClick={(e) =>
              open("admin", e.currentTarget, [
                { header: "Administrative access" },
                { label: "Lock Administrative Access", action: lockAdmin },
              ])
            }
          >
            <IconUnlock size={13} />
            <span>Admin</span>
          </button>
        </Show>
        <Show when={alerts().length}>
          <button
            class={["mb-item mb-alerts", { critical: alerts().some((a) => a.critical) }]}
            title="Alerts"
            onClick={(e) =>
              open("alerts", e.currentTarget, [
                { header: "Alerts" },
                ...alerts().map((a): MenuItem => ({ label: a.text, action: () => openAlert(a) })),
                "separator",
                ...(canAskNotifications() ? [{ label: "Notify Me in the Background…", action: askNotifications }] : []),
                { label: "Alert Settings…", action: () => launch("settings", { pane: "alerts" }) },
              ])
            }
          >
            <IconWarning size={13} />
            <span>{alerts().length}</span>
          </button>
        </Show>
        <button class="mb-item mb-icon" onClick={openSpotlight} aria-label="Search">
          <IconSearch size={14} />
        </button>
        <button class={["mb-item mb-icon mb-cc", { open: cc() }]} onClick={() => setCc((v) => !v)} aria-label="Quick Settings" title="Quick Settings">
          <IconSliders size={15} />
        </button>
        <span class="mb-item mb-user">{session()?.user.name}@{session()?.hostname}</span>
        <Clock />
      </div>
      <Show when={cc()}>
        <ControlCenter onClose={() => setCc(false)} />
      </Show>
    </header>
  );
}
