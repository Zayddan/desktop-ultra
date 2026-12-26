// Settings: the desktop's look and behavior (appearance, wallpaper, Dock,
// clock), where alerts go, and Desktop Ultra's own server settings.
import { createEffect, createSignal, For, onSettled, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { api, isImage } from "../api";
import { resetDock } from "../applist";
import { phone } from "../phone";
import { upload } from "../fileops";
import { ColorPicker } from "../ui/colorpicker";
import { ACCENTS, accentHex, accentName, homeDir, regionWeekStart, setLanguage, setTheme, setUiPref, setWallpaper, uiPrefs, type Theme, type WeekStart } from "../state";
import { LOCALES, locale, resolveLocale, t, type LanguagePref } from "../i18n";
import { customId, isCustomWallpaper, wallpaperClass, wallpaperDir, wallpaperName, wallpaperStyle, WALLPAPERS } from "../shell/wallpapers";
import { Group, Hero, Row, Switch } from "../ui/form";
import { G } from "../ui/glyphs";
import { IconAuto, IconMoon, IconSun } from "../ui/icons";
import { toast, toastError } from "../ui/overlays";
import { provideState, type WinState } from "../wm/store";
import ServerSettings from "./Settings";
import { ServerTime } from "./ServerTime";
import { AlertSettings } from "./AlertSettings";
import { Sidebar, SideItem, Toolbar } from "../ui/frame";
import { launch } from "./registry";
import { pickFile } from "../ui/filepicker";
import { editMenu, useMenus } from "../wm/menus";

type Pane = "appearance" | "wallpaper" | "dock" | "language" | "clock" | "alerts" | "server";

const PANES: { id: Pane; label: string; color: string; glyph: string }[] = [
  { id: "appearance", label: t("settings.panes.appearance"), color: "var(--accent)", glyph: "M12 3a9 9 0 1 0 0 18V3z" },
  { id: "wallpaper", label: t("settings.panes.wallpaper"), color: "#14a8a0", glyph: "M4 17l5-6 4 4 3-3 4 5zM8.5 8.5a1.5 1.5 0 1 0 .1 0" },
  { id: "dock", label: t("settings.panes.dock"), color: "#0a84ff", glyph: "M3 16h18v4H3zM6 12h3v3H6zM10.5 12h3v3h-3zM15 12h3v3h-3z" },
  { id: "language", label: t("settings.panes.language"), color: "#3a7bd5", glyph: "M12 3a9 9 0 1 0 .01 0M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" },
  { id: "clock", label: t("settings.panes.clock"), color: "#f57c00", glyph: "M12 4a8 8 0 1 0 .1 0M12 8v4l3 2" },
  { id: "alerts", label: t("settings.panes.alerts"), color: "#e5484d", glyph: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4" },
  { id: "server", label: t("settings.panes.server"), color: "#7a7d85", glyph: "M4 5h16v6H4zM4 13h16v6H4zM7 8h.1M7 16h.1" },
];

export default function SettingsApp(props: { win: WinState }) {
  const [pane, setPane] = createSignal<Pane>(untrack(() => (props.win.props.pane as Pane) ?? "appearance"));

  createEffect(
    () => props.win.id,
    (id) => provideState(id, () => ({ pane: pane() }))
  );
  // reopened on another pane (e.g. "Wallpaper Settings…")
  createEffect(
    () => props.win.props.pane as Pane | undefined,
    (p) => {
      if (p) setPane(p);
    }
  );

  useMenus(() => props.win, () => [
    editMenu(),
    { label: t("menus.view"), items: () => PANES.map((p) => ({ label: p.label, checked: pane() === p.id, action: () => setPane(p.id) })) },
  ]);

  return (
    <div class="prefs-app">
      <Sidebar app="settings">
        <For each={PANES} keyed={(p) => p.id}>
          {(p) => (
            <SideItem
              icon={
                <span class="prefs-nav-icon" style={{ background: p().color }}>
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d={p().glyph} />
                  </svg>
                </span>
              }
              label={p().label}
              current={pane() === p().id}
              onClick={() => setPane(p().id)}
            />
          )}
        </For>
      </Sidebar>
      <div class="prefs-pane app-main">
        <Toolbar title={PANES.find((p) => p.id === pane())?.label} />
        <Show when={pane() === "appearance"}>
          <AppearancePane />
        </Show>
        <Show when={pane() === "wallpaper"}>
          <WallpaperPane />
        </Show>
        <Show when={pane() === "dock"}>
          <DockPane />
        </Show>
        <Show when={pane() === "language"}>
          <LanguagePane />
        </Show>
        <Show when={pane() === "clock"}>
          <ClockPane />
        </Show>
        <Show when={pane() === "alerts"}>
          <AlertSettings />
        </Show>
        <Show when={pane() === "server"}>
          <ServerSettings win={props.win} />
        </Show>
      </div>
    </div>
  );
}

/** a pane's content (its title is in the toolbar) */
function PaneScroll(props: { title: string; children: JSX.Element }) {
  return (
    <div class="settings-scroll" aria-label={props.title}>
      {props.children}
    </div>
  );
}

function AppearancePane() {
  const [picking, setPicking] = createSignal(false);
  const themes: { id: Theme; label: string; icon: () => JSX.Element }[] = [
    { id: "light", label: t("settings.appearance.light"), icon: () => <IconSun size={16} /> },
    { id: "dark", label: t("settings.appearance.dark"), icon: () => <IconMoon size={16} /> },
    { id: "auto", label: t("settings.appearance.auto"), icon: () => <IconAuto size={16} /> },
  ];
  return (
    <PaneScroll title={t("settings.panes.appearance")}>
      <Hero
        glyph={G.palette}
        title={t("settings.panes.appearance")}
        subtitle={t("settings.appearance.hero", { theme: themes.find((x) => x.id === uiPrefs.theme)!.label, accent: accentName() })}
      />
      <Group title={t("settings.appearance.theme")} note={t("settings.appearance.themeNote")}>
        <div class="theme-cards">
          <For each={themes} keyed={(t) => t.id}>
            {(t) => (
              <button class={["theme-card", { on: uiPrefs.theme === t().id }]} aria-pressed={uiPrefs.theme === t().id ? "true" : "false"} onClick={() => setTheme(t().id)}>
                <span class={["theme-preview", t().id]}>
                  <span class="tp-bar" />
                  <span class="tp-win">
                    <span class="tp-dot" />
                  </span>
                </span>
                <span class="theme-label">
                  {t().icon()} {t().label}
                </span>
              </button>
            )}
          </For>
        </div>
      </Group>
      <Group title={t("settings.appearance.accent")} note={t("settings.appearance.accentNote")}>
        <div class="accent-row">
          <For each={Object.entries(ACCENTS)} keyed={([k]) => k}>
            {(a) => (
              <button
                class={["accent-swatch", { on: uiPrefs.accent === a()[0] }]}
                style={{ background: a()[1].color }}
                title={a()[1].name}
                aria-label={a()[1].name}
                onClick={() => setUiPref("accent", a()[0])}
              />
            )}
          </For>
          <span class="accent-custom-wrap">
            <button
              class={["accent-swatch", "accent-custom", { on: !ACCENTS[uiPrefs.accent] }]}
              style={ACCENTS[uiPrefs.accent] ? undefined : { background: accentHex() }}
              title={t("settings.appearance.customColor") + "…"}
              aria-label={t("settings.appearance.customColor")}
              aria-expanded={picking() ? "true" : "false"}
              data-color-picker-toggle
              onClick={() => setPicking((v) => !v)}
            />
            <Show when={picking()}>
              <ColorPicker value={accentHex()} onChange={(hex) => setUiPref("accent", hex)} onClose={() => setPicking(false)} />
            </Show>
          </span>
          <span class="muted accent-name">
            {accentName()}
            <Show when={!ACCENTS[uiPrefs.accent]}>
              {" "}
              <code>{accentHex()}</code>
            </Show>
          </span>
        </div>
      </Group>
    </PaneScroll>
  );
}

function WallpaperPane() {
  const [busy, setBusy] = createSignal(false);
  const all = () => [...WALLPAPERS.map((w) => w.id as string), ...uiPrefs.customWallpapers.map(customId)];

  function addPicture(path: string) {
    if (!uiPrefs.customWallpapers.includes(path)) setUiPref("customWallpapers", [...uiPrefs.customWallpapers, path]);
    setWallpaper(customId(path));
  }

  function uploadPicture() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setBusy(true);
      try {
        const dir = wallpaperDir(homeDir());
        await api.mkdir(dir, { parents: true }).catch(() => {});
        const [saved] = await upload([file], dir);
        if (saved) addPicture(saved.path);
      } catch (e) {
        toastError(e);
      } finally {
        setBusy(false);
      }
    };
    input.click();
  }

  async function choosePicture() {
    const p = await pickFile({ title: t("settings.wallpaper.choose"), confirm: t("settings.wallpaper.use"), accept: isImage });
    if (!p) return;
    try {
      const st = await api.stat(p);
      if (st.dir || !isImage(st)) return toast(t("settings.wallpaper.notImage"));
      addPicture(st.path);
    } catch (e) {
      toastError(e);
    }
  }

  function removePicture(id: string) {
    const path = id.slice(7);
    setUiPref(
      "customWallpapers",
      uiPrefs.customWallpapers.filter((p) => p !== path)
    );
    if (uiPrefs.wallpaper === id) setWallpaper("aurora");
  }

  return (
    <PaneScroll title={t("settings.panes.wallpaper")}>
      <Hero
        media={
          <span class={["wp-current-preview", wallpaperClass(uiPrefs.wallpaper)]}>
            <span class="wallpaper" style={wallpaperStyle(uiPrefs.wallpaper)} />
          </span>
        }
        title={wallpaperName(uiPrefs.wallpaper)}
        subtitle={isCustomWallpaper(uiPrefs.wallpaper) ? t("settings.wallpaper.own") : t("settings.wallpaper.builtIn")}
      >
        <div class="wp-actions">
          <button class="btn btn-small btn-primary" disabled={busy()} onClick={uploadPicture}>
            {busy() ? t("settings.wallpaper.uploading") : t("settings.wallpaper.add")}
          </button>
          <button class="btn btn-small" onClick={choosePicture}>
            {t("settings.wallpaper.onServer")}
          </button>
        </div>
      </Hero>
      <Group title={t("settings.wallpaper.all")} note={t("settings.wallpaper.note", { dir: "~/.local/share/desktop-ultra/wallpapers" })}>
      <div class="wp-grid">
        <For each={all()}>
          {(id) => (
            <div class={["wp-tile", { on: uiPrefs.wallpaper === id }]}>
              <button class={["wp-thumb", wallpaperClass(id)]} title={wallpaperName(id)} onClick={() => setWallpaper(id)}>
                <span class="wallpaper" style={wallpaperStyle(id)} />
              </button>
              <span class="wp-tile-name">{wallpaperName(id)}</span>
              <Show when={isCustomWallpaper(id)}>
                <button class="wp-remove" title={t("settings.wallpaper.remove")} aria-label={t("common.remove")} onClick={() => removePicture(id)}>
                  ×
                </button>
              </Show>
            </div>
          )}
        </For>
      </div>
      </Group>
    </PaneScroll>
  );
}

function DockPane() {
  return (
    <PaneScroll title={t("settings.panes.dock")}>
      <Hero glyph={G.dock} title={t("settings.panes.dock")} subtitle={t("settings.dock.hero")} />
      <Group title={t("settings.dock.look")}>
        <Row label={t("settings.dock.size")} icon={G.dock}>
          <div class="slider-row">
            <span class="muted">{t("settings.dock.small")}</span>
            <input type="range" min="36" max="72" step="2" value={uiPrefs.dockSize} onInput={(e) => setUiPref("dockSize", +e.currentTarget.value)} />
            <span class="muted">{t("settings.dock.large")}</span>
          </div>
        </Row>
        <Row label={t("settings.dock.magnify")} hint={t("settings.dock.magnifyHint")} icon={G.zoom} tone={uiPrefs.dockMagnify ? undefined : "off"}>
          <Switch on={uiPrefs.dockMagnify} onChange={(v) => setUiPref("dockMagnify", v)} label={t("settings.dock.magnify")} />
        </Row>
      </Group>
      <Group title={t("settings.dock.windows")}>
        <Row label={t("settings.dock.reopen")} hint={t("settings.dock.reopenHint")} icon={G.layers} tone={uiPrefs.restoreWindows ? undefined : "off"}>
          <Switch on={uiPrefs.restoreWindows} onChange={(v) => setUiPref("restoreWindows", v)} label={t("settings.dock.reopen")} />
        </Row>
      </Group>
      <Group title={t("settings.dock.apps")} note={phone() ? t("settings.dock.phoneNote") : t("settings.dock.appsNote")}>
        <Row label={t("settings.dock.choose")} hint={t("settings.dock.chooseHint")} icon={G.grid}>
          <button class="btn btn-small" onClick={() => launch("apps")}>
            {t("settings.dock.openApps")}
          </button>
        </Row>
        <Row label={t("settings.dock.defaults")} hint={t("settings.dock.defaultsHint")} icon={G.reset}>
          <button class="btn btn-small" onClick={resetDock}>
            {t("settings.dock.restore")}
          </button>
        </Row>
      </Group>
    </PaneScroll>
  );
}

/** 0 Sunday … 6 Saturday, in the interface's language (7 January 2024 was a Sunday) */
const dayName = (d: number) => new Intl.DateTimeFormat(locale(), { weekday: "long" }).format(new Date(2024, 0, 7 + d));

function LanguagePane() {
  const auto = LOCALES.find((l) => l.id === resolveLocale("auto"))!.name;
  return (
    <PaneScroll title={t("settings.panes.language")}>
      <Hero glyph={G.globe} title={t("settings.panes.language")} subtitle={t("settings.language.hero")} />
      <Group title={t("settings.language.language")} note={t("settings.language.note")}>
        <Row label={t("settings.language.interface")} icon={G.globe}>
          <select class="select" value={uiPrefs.language} onChange={(e) => setLanguage(e.currentTarget.value as LanguagePref)}>
            <option value="auto">{t("settings.language.auto", { language: auto })}</option>
            <For each={LOCALES}>{(l) => <option value={l.id}>{l.name}</option>}</For>
          </select>
        </Row>
      </Group>
      <Group title={t("settings.language.calendar")}>
        <Row label={t("settings.language.weekStart")} hint={t("settings.language.weekStartHint")} icon={G.calendar}>
          <select class="select" value={uiPrefs.weekStart} onChange={(e) => setUiPref("weekStart", e.currentTarget.value as WeekStart)}>
            <option value="auto">{t("settings.language.weekAuto", { day: dayName(regionWeekStart()) })}</option>
            <option value="monday">{dayName(1)}</option>
            <option value="sunday">{dayName(0)}</option>
            <option value="saturday">{dayName(6)}</option>
          </select>
        </Row>
      </Group>
    </PaneScroll>
  );
}

function ClockPane() {
  const [now, setNow] = createSignal(new Date());
  onSettled(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  });
  const preview = () => {
    const date = uiPrefs.clockDate ? new Intl.DateTimeFormat(locale(), { weekday: "short", month: "short", day: "numeric" }).format(now()) + "  " : "";
    const time = new Intl.DateTimeFormat(locale(), {
      hour: uiPrefs.clock24 ? "2-digit" : "numeric",
      minute: "2-digit",
      second: uiPrefs.clockSeconds ? "2-digit" : undefined,
      hourCycle: uiPrefs.clock24 ? "h23" : "h12",
    }).format(now());
    return date + time;
  };
  return (
    <PaneScroll title={t("settings.panes.clock")}>
      <Hero glyph={G.clock} title={<span class="clock-hero">{preview()}</span>} subtitle={t("settings.clock.hero")} />
      <Group title={t("settings.clock.menuBar")}>
        <Row label={t("settings.clock.h24")} icon={G.clock} tone={uiPrefs.clock24 ? undefined : "off"}>
          <Switch on={uiPrefs.clock24} onChange={(v) => setUiPref("clock24", v)} label={t("settings.clock.h24")} />
        </Row>
        <Row label={t("settings.clock.seconds")} icon={G.timer} tone={uiPrefs.clockSeconds ? undefined : "off"}>
          <Switch on={uiPrefs.clockSeconds} onChange={(v) => setUiPref("clockSeconds", v)} label={t("settings.clock.seconds")} />
        </Row>
        <Row label={t("settings.clock.date")} icon={G.calendar} tone={uiPrefs.clockDate ? undefined : "off"}>
          <Switch on={uiPrefs.clockDate} onChange={(v) => setUiPref("clockDate", v)} label={t("settings.clock.date")} />
        </Row>
      </Group>
      <ServerTime />
    </PaneScroll>
  );
}
