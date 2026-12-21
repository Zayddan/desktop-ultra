// Settings: the desktop's look and behavior (appearance, wallpaper, Dock,
// clock), where alerts go, and Desktop Ultra's own server settings.
import { createEffect, createSignal, For, onSettled, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { api, isImage } from "../api";
import { resetDock } from "../applist";
import { upload } from "../fileops";
import { ColorPicker } from "../ui/colorpicker";
import { ACCENTS, accentHex, accentName, homeDir, regionWeekStart, setTheme, setUiPref, setWallpaper, uiPrefs, type Theme, type WeekStart } from "../state";
import { customId, isCustomWallpaper, wallpaperClass, wallpaperDir, wallpaperName, wallpaperStyle, WALLPAPERS } from "../shell/wallpapers";
import { Group, Hero, Row, Switch } from "../ui/form";
import { G } from "../ui/glyphs";
import { IconAuto, IconMoon, IconSun } from "../ui/icons";
import { toast, toastError } from "../ui/overlays";
import type { WinState } from "../wm/store";
import ServerSettings from "./Settings";
import { ServerTime } from "./ServerTime";
import { AlertSettings } from "./AlertSettings";
import { Sidebar, SideItem, Toolbar } from "../ui/frame";
import { launch } from "./registry";
import { pickFile } from "../ui/filepicker";
import { editMenu, useMenus } from "../wm/menus";

type Pane = "appearance" | "wallpaper" | "dock" | "clock" | "alerts" | "server";

const PANES: { id: Pane; label: string; color: string; glyph: string }[] = [
  { id: "appearance", label: "Appearance", color: "var(--accent)", glyph: "M12 3a9 9 0 1 0 0 18V3z" },
  { id: "wallpaper", label: "Wallpaper", color: "#14a8a0", glyph: "M4 17l5-6 4 4 3-3 4 5zM8.5 8.5a1.5 1.5 0 1 0 .1 0" },
  { id: "dock", label: "Dock", color: "#0a84ff", glyph: "M3 16h18v4H3zM6 12h3v3H6zM10.5 12h3v3h-3zM15 12h3v3h-3z" },
  { id: "clock", label: "Date & Time", color: "#f57c00", glyph: "M12 4a8 8 0 1 0 .1 0M12 8v4l3 2" },
  { id: "alerts", label: "Alerts", color: "#e5484d", glyph: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4" },
  { id: "server", label: "Server", color: "#7a7d85", glyph: "M4 5h16v6H4zM4 13h16v6H4zM7 8h.1M7 16h.1" },
];

export default function SettingsApp(props: { win: WinState }) {
  const [pane, setPane] = createSignal<Pane>(untrack(() => (props.win.props.pane as Pane) ?? "appearance"));
  // reopened on another pane (e.g. "Wallpaper Settings…")
  createEffect(
    () => props.win.props.pane as Pane | undefined,
    (p) => {
      if (p) setPane(p);
    }
  );

  useMenus(() => props.win, () => [
    editMenu(),
    { label: "View", items: () => PANES.map((p) => ({ label: p.label, checked: pane() === p.id, action: () => setPane(p.id) })) },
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
    { id: "light", label: "Light", icon: () => <IconSun size={16} /> },
    { id: "dark", label: "Dark", icon: () => <IconMoon size={16} /> },
    { id: "auto", label: "Automatic", icon: () => <IconAuto size={16} /> },
  ];
  return (
    <PaneScroll title="Appearance">
      <Hero glyph={G.palette} title="Appearance" subtitle={`${uiPrefs.theme === "auto" ? "Automatic" : uiPrefs.theme === "dark" ? "Dark" : "Light"} theme · ${accentName()} accent. Saved with your account, so every device looks the same.`} />
      <Group title="Theme" note="Automatic follows your device's light or dark setting.">
        <div class="theme-cards">
          <For each={themes} keyed={(t) => t.id}>
            {(t) => (
              <button class={["theme-card", { on: uiPrefs.theme === t().id }]} onClick={() => setTheme(t().id)}>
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
      <Group title="Accent color" note="Buttons, selections and highlights.">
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
              title="Custom Color…"
              aria-label="Custom Color"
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
    const p = await pickFile({ title: "Choose a Picture", confirm: "Use as Wallpaper", accept: isImage });
    if (!p) return;
    try {
      const st = await api.stat(p);
      if (st.dir || !isImage(st)) return toast("That's not an image file.");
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
    <PaneScroll title="Wallpaper">
      <Hero
        media={
          <span class={["wp-current-preview", wallpaperClass(uiPrefs.wallpaper)]}>
            <span class="wallpaper" style={wallpaperStyle(uiPrefs.wallpaper)} />
          </span>
        }
        title={wallpaperName(uiPrefs.wallpaper)}
        subtitle={isCustomWallpaper(uiPrefs.wallpaper) ? "A picture of your own." : "Built-in wallpapers change with light and dark appearance."}
      >
        <div class="wp-actions">
          <button class="btn btn-small btn-primary" disabled={busy()} onClick={uploadPicture}>
            {busy() ? "Uploading…" : "Add Picture…"}
          </button>
          <button class="btn btn-small" onClick={choosePicture}>
            Choose a Picture on This Server…
          </button>
        </div>
      </Hero>
      <Group title="Wallpapers" note={<>Uploaded pictures are kept in ~/.local/share/desktop-ultra/wallpapers. You can also right-click an image in Files and choose “Set as Wallpaper”.</>}>
      <div class="wp-grid">
        <For each={all()}>
          {(id) => (
            <div class={["wp-tile", { on: uiPrefs.wallpaper === id }]}>
              <button class={["wp-thumb", wallpaperClass(id)]} title={wallpaperName(id)} onClick={() => setWallpaper(id)}>
                <span class="wallpaper" style={wallpaperStyle(id)} />
              </button>
              <span class="wp-tile-name">{wallpaperName(id)}</span>
              <Show when={isCustomWallpaper(id)}>
                <button class="wp-remove" title="Remove from wallpapers" aria-label="Remove" onClick={() => removePicture(id)}>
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
    <PaneScroll title="Dock">
      <Hero glyph={G.dock} title="Dock" subtitle="Your apps along the bottom of the screen. Changes apply at once, on every device you sign in from." />
      <Group title="Look">
        <Row label="Size" icon={G.dock}>
          <div class="slider-row">
            <span class="muted">Small</span>
            <input type="range" min="36" max="72" step="2" value={uiPrefs.dockSize} onInput={(e) => setUiPref("dockSize", +e.currentTarget.value)} />
            <span class="muted">Large</span>
          </div>
        </Row>
        <Row label="Magnification" hint="Icons grow under the pointer." icon={G.zoom} tone={uiPrefs.dockMagnify ? undefined : "off"}>
          <Switch on={uiPrefs.dockMagnify} onChange={(v) => setUiPref("dockMagnify", v)} label="Magnification" />
        </Row>
      </Group>
      <Group title="Apps in the Dock" note="Drag an icon to move it, drag it out of the Dock to remove it, or drag an app from the Apps window into the Dock.">
        <Row label="Choose apps" hint="Every app installed, to add to the Dock." icon={G.grid}>
          <button class="btn btn-small" onClick={() => launch("apps")}>
            Open Apps
          </button>
        </Row>
        <Row label="Default apps and order" hint="Put back the apps the Dock started with." icon={G.reset}>
          <button class="btn btn-small" onClick={resetDock}>
            Restore Default Dock
          </button>
        </Row>
      </Group>
    </PaneScroll>
  );
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function ClockPane() {
  const [now, setNow] = createSignal(new Date());
  onSettled(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  });
  const preview = () => {
    const date = uiPrefs.clockDate ? new Intl.DateTimeFormat("en", { weekday: "short", month: "short", day: "numeric" }).format(now()) + "  " : "";
    const time = new Intl.DateTimeFormat("en", {
      hour: uiPrefs.clock24 ? "2-digit" : "numeric",
      minute: "2-digit",
      second: uiPrefs.clockSeconds ? "2-digit" : undefined,
      hourCycle: uiPrefs.clock24 ? "h23" : "h12",
    }).format(now());
    return date + time;
  };
  return (
    <PaneScroll title="Date & Time">
      <Hero glyph={G.clock} title={<span class="clock-hero">{preview()}</span>} subtitle="The menu bar clock, in this device's time." />
      <Group title="Menu bar clock">
        <Row label="24-hour time" icon={G.clock} tone={uiPrefs.clock24 ? undefined : "off"}>
          <Switch on={uiPrefs.clock24} onChange={(v) => setUiPref("clock24", v)} label="24-hour time" />
        </Row>
        <Row label="Show seconds" icon={G.timer} tone={uiPrefs.clockSeconds ? undefined : "off"}>
          <Switch on={uiPrefs.clockSeconds} onChange={(v) => setUiPref("clockSeconds", v)} label="Show seconds" />
        </Row>
        <Row label="Show the date" icon={G.calendar} tone={uiPrefs.clockDate ? undefined : "off"}>
          <Switch on={uiPrefs.clockDate} onChange={(v) => setUiPref("clockDate", v)} label="Show the date" />
        </Row>
      </Group>
      <Group title="Calendar">
        <Row label="First day of the week" hint="In calendars and date pickers." icon={G.calendar}>
          <select class="select" value={uiPrefs.weekStart} onChange={(e) => setUiPref("weekStart", e.currentTarget.value as WeekStart)}>
            <option value="auto">Automatic ({DAY_NAMES[regionWeekStart()]})</option>
            <option value="monday">Monday</option>
            <option value="sunday">Sunday</option>
            <option value="saturday">Saturday</option>
          </select>
        </Row>
      </Group>
      <ServerTime />
    </PaneScroll>
  );
}
