// Wallpapers: the built-in ones are pure CSS (layered gradients, styles.css
// under .wp-<id>) with a light and a dark variant; the user can add their own
// pictures ("custom:<path>").
import { api, baseName } from "../api";
import { setUiPref, setWallpaper, uiPrefs } from "../state";

export const WALLPAPERS = [
  { id: "aurora", name: "Aurora" },
  { id: "dune", name: "Dune" },
  { id: "lagoon", name: "Lagoon" },
  { id: "bloom", name: "Bloom" },
  { id: "graphite", name: "Graphite" },
] as const;

/** where pictures uploaded as wallpapers go */
export const wallpaperDir = (home: string) => `${home}/.local/share/desktop-ultra/wallpapers`;

export const isCustomWallpaper = (id: string) => id.startsWith("custom:");
export const customId = (path: string) => `custom:${path}`;
export const wallpaperName = (id: string) => (isCustomWallpaper(id) ? baseName(id.slice(7)) : (WALLPAPERS.find((w) => w.id === id)?.name ?? id));

export const wallpaperClass = (id: string) => (isCustomWallpaper(id) ? "wp-custom" : `wp-${id}`);

export const wallpaperStyle = (id: string) =>
  isCustomWallpaper(id) ? { "background-image": `url("${api.rawUrl(id.slice(7)).replace(/"/g, "%22")}")` } : undefined;

/** "Set as Wallpaper" on an image file. */
export function useAsWallpaper(path: string) {
  if (!uiPrefs.customWallpapers.includes(path)) setUiPref("customWallpapers", [...uiPrefs.customWallpapers, path]);
  setWallpaper(customId(path));
}
