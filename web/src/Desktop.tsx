// The logged-in shell: wallpaper, desktop icons (= home folder), windows,
// menu bar, Dock, search and the global overlays.
import { For, onSettled, Show } from "solid-js";
import { loadPrefs, prefsLoaded, session, uiPrefs } from "./state";
import { windows } from "./wm/store";
import { useSession } from "./wm/session";
import Window from "./wm/Window";
import { DialogHost, MenuHost, ToastHost } from "./ui/overlays";
import { nextArea, openMenuOfFocus } from "./ui/focus";
import { isMac } from "./ui/keys";
import { AboutAppHost } from "./ui/aboutapp";
import { ReloadPrompt } from "./ui/reload";
import { FilePickerHost } from "./ui/filepicker";
import DesktopIcons from "./shell/DesktopIcons";
import MenuBar from "./shell/MenuBar";
import Dock from "./shell/Dock";
import { SwitcherHost } from "./shell/Switcher";
import Spotlight, { toggleSpotlight } from "./shell/Spotlight";
import { AdminDialogHost, refreshAdmin } from "./admin";
import { PasskeyHost } from "./passkeys";
import { AppDragGhost } from "./shell/appdrag";
import { wallpaperClass, wallpaperStyle } from "./shell/wallpapers";
import { FolderCustomizeHost } from "./ui/foldercustom";
import { loadFolderPrefs } from "./folders";
import { loadInstalledApps } from "./installed";
import { loadAppPrefs } from "./applist";
import { loadWidgetPrefs, widgetsLoaded } from "./widgets";
import { watchUpdates } from "./packages";
import { watchAlerts } from "./alerts";
import { WidgetGalleryHost, WidgetLayer } from "./shell/widgets/Widgets";
import { PendingSettingsHost } from "./apps/Settings";

export default function Desktop() {
  useSession();
  onSettled(() => {
    loadPrefs();
    loadInstalledApps();
    loadAppPrefs();
    loadFolderPrefs();
    loadWidgetPrefs();
    watchUpdates();
    watchAlerts();
    refreshAdmin();
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      // Ctrl+K stays with the terminal (readline "kill line")
      const inTerminal = !!(e.target as HTMLElement).closest?.(".xterm");
      if ((e.ctrlKey && e.code === "Space") || (e.altKey && e.code === "Space") || (mod && e.key.toLowerCase() === "k" && (e.metaKey || !inTerminal))) {
        e.preventDefault();
        e.stopPropagation();
        toggleSpotlight();
      }
      // F6 alone belongs to the program in a terminal
      if (e.key === "F6" && (mod || !inTerminal)) {
        e.preventDefault();
        e.stopPropagation();
        nextArea(e.shiftKey);
      }
      // other systems' browsers open the menu for this key themselves
      if (isMac && e.key === "F10" && e.shiftKey && !inTerminal) {
        e.preventDefault();
        openMenuOfFocus();
      }
    };
    // capture phase so a focused terminal cannot swallow the shortcut
    window.addEventListener("keydown", onKey, true);
    // dropping files outside a target must not navigate the browser away
    const stop = (e: DragEvent) => e.preventDefault();
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    // the server checks the catalog for withdrawn apps every few hours
    const appsTimer = setInterval(loadInstalledApps, 30 * 60_000);
    return () => {
      clearInterval(appsTimer);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("dragover", stop);
      window.removeEventListener("drop", stop);
    };
  });

  return (
    <div class={["shell", wallpaperClass(uiPrefs.wallpaper), { "in-app": windows.some((w) => !w.minimized && !w.anim) }]}>
      <div class="wallpaper" style={wallpaperStyle(uiPrefs.wallpaper)} />
      {/* one scrolling page on phones */}
      <main class="home">
        <Show when={prefsLoaded()}>
          <DesktopIcons />
        </Show>
        <Show when={widgetsLoaded()}>
          <WidgetLayer />
        </Show>
      </main>
      <div class="window-layer">
        <For each={windows} keyed={(w) => w.id}>
          {(w) => <Window win={w()} />}
        </For>
      </div>
      <MenuBar />
      <Dock />
      <WidgetGalleryHost />
      <Spotlight />
      <PasskeyHost />
      <AppDragGhost />
      <FolderCustomizeHost />
      <Show when={session()?.user.name}>{(u) => <PendingSettingsHost user={u()} />}</Show>
      <FilePickerHost />
      <AboutAppHost />
      <DialogHost />
      <AdminDialogHost />
      <SwitcherHost />
      <MenuHost />
      <ToastHost />
      <ReloadPrompt />
      <Show when={session()?.dev}>
        <div class="dev-banner">DEV MODE — no authentication</div>
      </Show>
    </div>
  );
}
