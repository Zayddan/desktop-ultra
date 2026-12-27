import { setEditingWidgets } from "../widgets";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api } from "../api";
import { apps, launch } from "../apps/registry";
import { newFolder, newTextFile, pickAndUpload, uploading } from "../fileops";
import { darkMode, homeDir, session, setSession, setTheme, setWallpaper, uiPrefs, setUiPrefs, saveUiPrefs, type Theme } from "../state";
import { IconAuto, IconMoon, IconSearch, IconSliders, IconSun, IconUnlock, IconWarning, LogoMark } from "../ui/icons";
import { alerts, alertText, askNotifications, canAskNotifications, openAlert } from "../alerts";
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
import { openSwitcher } from "./Switcher";
import { phone } from "../phone";
import { customId, wallpaperClass, wallpaperName, wallpaperStyle, WALLPAPERS } from "./wallpapers";
import { timeFormat } from "../clock";
import { locale, t } from "../i18n";
import { keys } from "../ui/keys";

export async function logout() {
  try {
    await api.logout();
  } catch {}
  closeAllWindows();
  setSession(null);
}

const dateFmt = new Intl.DateTimeFormat(locale(), { weekday: "short", month: "short", day: "numeric" });

const fullFmt = timeFormat({ dateStyle: "full", timeStyle: "medium" });

/** The menu bar clock, as set in Settings > Date & Time. */
function Clock() {
  const [now, setNow] = createSignal(new Date());
  const timeFmt = createMemo(
    () =>
      new Intl.DateTimeFormat(locale(), {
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
    <span class="mb-clock" title={fullFmt.format(now())}>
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
    { id: "light", label: t("settings.appearance.light"), icon: () => <IconSun size={18} /> },
    { id: "dark", label: t("settings.appearance.dark"), icon: () => <IconMoon size={18} /> },
    { id: "auto", label: t("menubar.auto"), icon: () => <IconAuto size={18} /> },
  ];
  return (
    <div class="control-center">
      <div class="cc-tile">
        <div class="cc-title">{t("settings.panes.appearance")}</div>
        <div class="cc-themes">
          <For each={themes}>
            {(t) => (
              <button class={["cc-theme", { on: uiPrefs.theme === t.id }]} aria-pressed={uiPrefs.theme === t.id ? "true" : "false"} onClick={() => setTheme(t.id)}>
                <span class="cc-theme-icon">{t.icon()}</span>
                <span>{t.label}</span>
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="cc-tile">
        <div class="cc-title">{t("settings.panes.wallpaper")}</div>
        <div class="cc-wallpapers">
          <For each={[...WALLPAPERS.map((w) => w.id as string), ...uiPrefs.customWallpapers.map(customId)]}>
            {(id) => (
              <button class={["cc-wp", wallpaperClass(id), { on: uiPrefs.wallpaper === id }]} aria-pressed={uiPrefs.wallpaper === id ? "true" : "false"} title={wallpaperName(id)} onClick={() => setWallpaper(id)}>
                <span class="wallpaper" style={wallpaperStyle(id)} />
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="cc-tile cc-row">
        <span>{t("menubar.dockMagnify")}</span>
        <button
          class={["switch", { on: uiPrefs.dockMagnify }]}
          role="switch"
          aria-label={t("menubar.dockMagnify")}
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
  [t("shortcuts.search"), keys("Ctrl Space  ·  Ctrl K", "⌘K  ·  ⌥Space")],
  [t("shortcuts.area"), t("shortcuts.areaKeys", { keys: keys("Ctrl F6") })],
  [t("shortcuts.menu"), keys("Shift F10")],
  [t("shortcuts.open"), t("shortcuts.openKeys")],
  [t("common.rename"), "F2"],
  [t("shortcuts.trash"), keys("Delete", "⌘⌫")],
  [t("shortcuts.copyFiles"), keys("Ctrl C / X / V")],
  [t("shortcuts.selectAll"), keys("Ctrl A")],
  [t("shortcuts.up"), keys("Backspace", "⌘↑")],
  [t("shortcuts.backForward"), keys("Alt ← / Alt →")],
  [t("shortcuts.hidden"), keys("Ctrl H", "⌃H")],
  [t("shortcuts.save"), keys("Ctrl S")],
  [t("shortcuts.dragCopy"), t("shortcuts.dragCopyKeys", { key: keys("Alt", "⌥") })],
];

export default function MenuBar() {
  const [cc, setCc] = createSignal(false);
  const [openKey, setOpenKey] = createSignal<string | null>(null);

  const active = () => windows.find((w) => w.id === activeId());
  const appName = () => {
    const w = active();
    if (!w) return t("menubar.desktop");
    return appOfWindow(w)?.name ?? (w.app === "app" ? String(w.props.name ?? t("menubar.app")) : apps[w.app].name);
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
          { label: t("menubar.aboutServer"), action: () => launch("about") },
          "separator",
          { label: t("menubar.settings"), action: () => launch("settings") },
          { label: t("menubar.apps"), action: () => launch("apps") },
        ];
      }
      const about = appOfWindow(w);
      return [
        // About This Server is already an about window
        ...(about && w.app !== "about" ? ([{ label: t("menubar.aboutApp", { name }), action: () => showAbout(about) }, "separator"] as MenuItem[]) : []),
        { label: t("menubar.hide", { name }), action: () => siblings(w).forEach((x) => minimizeWindow(x.id)) },
        { label: t("menubar.hideOthers"), disabled: windows.length < 2, action: () => windows.forEach((x) => !siblings(w).includes(x) && !x.minimized && minimizeWindow(x.id)) },
        "separator",
        { label: t("menubar.quit", { name }), action: () => siblings(w).forEach((x) => requestClose(x.id)) },
      ];
    },
  });

  /** The desktop's own menus, when no window is in front (like the Finder). */
  const desktopMenus = (): AppMenu[] => [
    {
      label: t("menus.file"),
      items: () => [
        { label: t("menubar.newFilesWindow"), action: () => launch("files", { path: homeDir() }) },
        { label: t("menubar.newFolder"), action: () => newFolder(homeDir()) },
        { label: t("menubar.newTextFile"), action: () => newTextFile(homeDir()) },
        "separator",
        { label: t("menubar.newTerminal"), action: () => launch("terminal") },
        { label: t("menubar.newTextDocument"), action: () => launch("editor") },
        "separator",
        { label: t("menubar.upload"), action: () => pickAndUpload(homeDir()) },
      ],
    },
    {
      label: t("menus.view"),
      items: () => [
        { label: fullscreen() ? t("menubar.exitFullScreen") : t("menubar.enterFullScreen"), disabled: !document.fullscreenEnabled, action: toggleFullscreen },
        "separator",
        {
          label: t("settings.panes.appearance"),
          submenu: [
            { label: t("settings.appearance.light"), checked: uiPrefs.theme === "light", action: () => setTheme("light") },
            { label: t("settings.appearance.dark"), checked: uiPrefs.theme === "dark", action: () => setTheme("dark") },
            { label: t("settings.appearance.auto"), checked: uiPrefs.theme === "auto", action: () => setTheme("auto") },
          ],
        },
        { label: t("settings.panes.wallpaper"), submenu: WALLPAPERS.map((w) => ({ label: w.name, checked: uiPrefs.wallpaper === w.id, action: () => setWallpaper(w.id) })) },
        "separator",
        { label: t("menubar.editWidgets"), action: () => setEditingWidgets(true) },
      ],
    },
    { label: t("menus.go"), items: () => goItems((p) => launch("files", { path: p })) },
  ];

  /** Default menus for an app that doesn't provide its own. */
  const defaultMenus = (w: WinState): AppMenu[] => [
    ...(apps[w.app].single || w.app === "app" ? [] : [{ label: t("menus.file"), items: () => [{ label: t("menubar.newWindow", { name: apps[w.app].name }), action: () => launch(w.app) }] as MenuItem[] }]),
    // apps in a frame (Code, installed apps) handle editing themselves
    ...(w.app === "code" || w.app === "app" ? [] : [{ label: t("menus.edit"), items: textEditItems }]),
  ];

  const windowMenu = (): AppMenu => ({
    label: t("menus.window"),
    items: () => {
      const w = active();
      const list: MenuItem[] = [
        { label: t("menubar.minimize"), disabled: !w, action: () => w && minimizeWindow(w.id) },
        { label: t("menubar.zoom"), disabled: !w, action: () => w && toggleMaximize(w.id) },
        "separator",
        { label: t("menubar.bringAll"), disabled: !windows.length, action: bringAllToFront },
        { label: t("menubar.showDesktop"), disabled: !windows.length, action: () => windows.forEach((x) => !x.minimized && minimizeWindow(x.id)) },
      ];
      if (windows.length) list.push("separator");
      for (const x of windows) list.push({ label: windowTitle(x), checked: x.id === activeId(), action: () => focusWindow(x.id) });
      return list;
    },
  });

  const helpMenu: AppMenu = {
    label: t("menus.help"),
    items: () => [
      { label: t("menubar.shortcuts"), action: () => confirmAction(t("menubar.shortcuts"), SHORTCUTS.map(([a, k]) => `${a}\u2003${k}`).join("\n"), t("common.done")) },
      { label: t("menubar.aboutServer"), action: () => launch("about") },
    ],
  };

  /** What every app's menus have, whether it wrote them or not: Close Window
   *  (in File, or a File menu of its own) and Full Screen (in View). */
  const withStandard = (w: WinState, own: AppMenu[]): AppMenu[] => {
    // apps not translated yet still name their menus in English
    const named = (m: AppMenu, key: "file" | "edit" | "view") => m.label === t(`menus.${key}`) || m.label === { file: "File", edit: "Edit", view: "View" }[key];
    const has = (m: AppMenu, label: string) => m.items().some((it) => typeof it === "object" && "label" in it && it.label === label);
    const fs = (): MenuItem => ({ label: fullscreen() ? t("menubar.exitFullScreen") : t("menubar.enterFullScreen"), disabled: !document.fullscreenEnabled, action: toggleFullscreen });
    const close: MenuItem = { label: t("menubar.closeWindow"), action: () => requestClose(w.id) };
    const out = own.map((m) =>
      named(m, "view") && !has(m, t("menubar.enterFullScreen")) && !has(m, t("menubar.exitFullScreen"))
        ? { ...m, items: () => [...m.items(), "separator" as const, fs()] }
        : m
    );
    if (!out.some((m) => has(m, t("menubar.closeWindow")))) {
      const i = out.findIndex((m) => named(m, "file"));
      if (i < 0) out.unshift({ label: t("menus.file"), items: () => [close] });
      else {
        const file = out[i];
        out[i] = { ...file, items: () => [...file.items(), "separator", close] };
      }
    }
    if (!out.some((m) => named(m, "view"))) {
      const at = out.findIndex((m) => !named(m, "file") && !named(m, "edit"));
      out.splice(at < 0 ? out.length : at, 0, { label: t("menus.view"), items: () => [fs()] });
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

  /** Phones have room for one menu: the app's, with the others inside. */
  const phoneItems = (): MenuItem[] => {
    const [app, ...rest] = menus();
    const own = rest.filter((m) => m.key !== "Window" && m.key !== "Help");
    return [...own.map((m) => ({ label: m.label, submenu: m.items() })), "separator", ...app.items()];
  };

  const logoItems = (): MenuItem[] => [
    { label: t("menubar.aboutServer"), action: () => launch("about") },
    { label: t("menubar.settings"), action: () => launch("settings") },
    { label: t("menubar.apps"), action: () => launch("apps") },
    "separator",
    { label: t("menubar.search"), action: openSpotlight, hint: keys("Ctrl Space", "⌘K") },
    { label: darkMode() ? t("menubar.toLight") : t("menubar.toDark"), action: () => setTheme(darkMode() ? "light" : "dark") },
    "separator",
    ...(adminStatus().root
      ? []
      : adminUnlocked()
        ? [{ label: t("menubar.lockAdmin"), action: lockAdmin }]
        : [{ label: t("menubar.unlockAdmin"), action: () => void requestAdmin() }]),
    { label: t("menubar.passkeys"), action: openPasskeys },
    { label: t("menubar.logOutAs", { user: session()?.user.name ?? "" }), action: async () => (await confirmAction(t("menubar.logOutTitle"), t("menubar.logOutText"), t("menubar.logOut"))) && logout() },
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
    }, (dir) => side(anchor, dir)?.click());
  }

  /** the arrows: the title before or after this one */
  function side(from: HTMLElement, dir: 1 | -1) {
    const all = [...document.querySelectorAll<HTMLElement>(".menubar .mb-left .mb-item")];
    const at = all.indexOf(from);
    if (at < 0) return;
    closeMenu();
    const next = all[(at + dir + all.length) % all.length];
    next.focus();
    return next;
  }

  /** While a menu is open, hovering another title switches to it. */
  function hover(key: string, anchor: HTMLElement, items: () => MenuItem[]) {
    if (openKey() && openKey() !== key && menuOpen()) {
      closeMenu();
      open(key, anchor, items());
    }
  }

  return (
    <header
      class="menubar"
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        const el = e.target as HTMLElement;
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") side(el, e.key === "ArrowRight" ? 1 : -1);
        else if (e.key === "ArrowDown" && el.getAttribute("aria-haspopup")) el.click();
        else return;
        e.preventDefault();
      }}
    >
      <div class="mb-left">
        <button
          class="mb-item mb-logo"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => open("logo", e.currentTarget, logoItems())}
          onPointerEnter={(e) => hover("logo", e.currentTarget, logoItems)}
          aria-label={t("menubar.mainMenu")}
          aria-haspopup="menu"
          aria-expanded={openKey() === "logo" ? "true" : "false"}
        >
          <LogoMark size={15} />
        </button>
        <For each={phone() ? menus().slice(0, 1).map((m) => ({ ...m, items: phoneItems })) : menus()} keyed={(m) => m.key}>
          {(m) => (
            <button
              class={["mb-item", { bold: !!m().bold }]}
              aria-haspopup="menu"
              aria-expanded={openKey() === m().key ? "true" : "false"}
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
            <span class="mb-upload" title={t("menubar.uploading")}>
              <span class="mb-upload-ring" style={{ "--p": `${u().total ? (u().loaded / u().total) * 100 : 0}` }} />
              {t("menubar.files", { count: u().count })}
            </span>
          )}
        </Show>
        <Show when={adminUnlocked() && !adminStatus().root}>
          <button
            class="mb-item mb-admin"
            title={t("menubar.adminUnlocked")}
            onClick={(e) =>
              open("admin", e.currentTarget, [
                { header: t("menubar.adminAccess") },
                { label: t("menubar.lockAdmin"), action: lockAdmin },
              ])
            }
          >
            <IconUnlock size={13} />
            <span>{t("menubar.admin")}</span>
          </button>
        </Show>
        <Show when={alerts().length}>
          <button
            class={["mb-item mb-alerts", { critical: alerts().some((a) => a.critical) }]}
            title={t("settings.panes.alerts")}
            onClick={(e) =>
              open("alerts", e.currentTarget, [
                { header: t("settings.panes.alerts") },
                ...alerts().map((a): MenuItem => ({ label: alertText(a), action: () => openAlert(a) })),
                "separator",
                ...(canAskNotifications() ? [{ label: t("menubar.notifyBackground"), action: askNotifications }] : []),
                { label: t("menubar.alertSettings"), action: () => launch("settings", { pane: "alerts" }) },
              ])
            }
          >
            <IconWarning size={13} />
            <span>{alerts().length}</span>
          </button>
        </Show>
        <button class="mb-item mb-icon" onClick={openSpotlight} aria-label={t("menubar.searchLabel")}>
          <IconSearch size={14} />
        </button>
        <Show when={phone() && windows.length}>
          <button class="mb-item mb-icon mb-windows" onClick={openSwitcher} aria-label={`${t("phone.windows")}: ${windows.length}`}>
            <span>{windows.length}</span>
          </button>
        </Show>
        <button class={["mb-item mb-icon mb-cc", { open: cc() }]} onClick={() => setCc((v) => !v)} aria-label={t("menubar.quickSettings")} aria-expanded={cc() ? "true" : "false"} title={t("menubar.quickSettings")}>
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
