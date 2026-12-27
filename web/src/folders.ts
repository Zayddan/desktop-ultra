// Folders the user organizes: the Files sidebar (sections they create, the
// folders in them) and how a folder looks (a color, an icon drawn on it).
// Saved as the "folders" preference.
import { createSignal } from "solid-js";
import { api } from "./api";
import { accentHex, accentName, homeDir, uiPrefs } from "./state";
import { t } from "./i18n";

export interface SidebarSection {
  id: string;
  name: string;
  items: string[];
  collapsed?: boolean;
}

export interface FolderLook {
  color?: string;
  icon?: string;
}

interface FolderPrefs {
  sections: SidebarSection[] | null;
  looks: Record<string, FolderLook>;
}

export interface FolderColor {
  name: string;
  back: [string, string];
  front: [string, string];
  glyph: string;
}

export const FOLDER_COLORS: Record<string, FolderColor> = {
  violet: { name: t("accents.violet"), back: ["#8a76ff", "#5f45ea"], front: ["#b3a5ff", "#7c66fb"], glyph: "#3a24a8" },
  blue: { name: t("accents.blue"), back: ["#5aa9ff", "#1f6fe0"], front: ["#8cc4ff", "#4a90f0"], glyph: "#0d3f8f" },
  teal: { name: t("accents.teal"), back: ["#4fd1c5", "#1a9a8f"], front: ["#8ae6de", "#3bbfb3"], glyph: "#0b5c55" },
  green: { name: t("accents.green"), back: ["#6dde7a", "#2f9e44"], front: ["#9ff0a8", "#52c45f"], glyph: "#1d5e28" },
  yellow: { name: t("accents.yellow"), back: ["#ffd65c", "#e0a800"], front: ["#ffe48f", "#f5c033"], glyph: "#7a5a00" },
  orange: { name: t("accents.orange"), back: ["#ffae5c", "#e8730c"], front: ["#ffc98f", "#f59433"], glyph: "#7a3a00" },
  red: { name: t("accents.red"), back: ["#ff7a72", "#d93a30"], front: ["#ffa39d", "#f05a50"], glyph: "#7a1510" },
  pink: { name: t("accents.pink"), back: ["#ff8ac8", "#d9409a"], front: ["#ffb3dc", "#f06ab3"], glyph: "#7a1050" },
  graphite: { name: t("accents.graphite"), back: ["#a0a4ad", "#5f636b"], front: ["#c6c9d0", "#868a93"], glyph: "#33363c" },
  brown: { name: t("accents.brown"), back: ["#c79a6b", "#8a5a2e"], front: ["#ddb98f", "#a8774a"], glyph: "#4a2c10" },
};
function mix(hex: string, to: number, t: number) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.round(v + (to - v) * t).toString(16).padStart(2, "0");
  return `#${ch(n >> 16)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}

/** Folders without a color of their own follow the accent color (Settings →
 * Appearance): a preset's own shades, or made from a color of one's own like the presets'. */
export function accentFolder(): FolderColor {
  const preset = FOLDER_COLORS[uiPrefs.accent];
  if (preset) return preset;
  const c = accentHex();
  if (c === accentHex("violet")) return FOLDER_COLORS.violet;
  return {
    name: accentName(),
    back: [mix(c, 255, 0.2), mix(c, 0, 0.1)],
    front: [mix(c, 255, 0.45), mix(c, 255, 0.1)],
    glyph: mix(c, 0, 0.5),
  };
}

/** Icons drawn on the front of a folder (strokes in its 100×100 box). */
export const FOLDER_GLYPHS: Record<string, { name: string; d: string }> = {
  star: { name: t("glyphs.star"), d: "M50 42l3.5 7.2 7.9 1.1-5.7 5.6 1.3 7.9L50 60.1l-7 3.7 1.3-7.9-5.7-5.6 7.9-1.1z" },
  heart: { name: t("glyphs.heart"), d: "M50 62s-11-6.5-11-13.5a5.5 5.5 0 0 1 11-1.5 5.5 5.5 0 0 1 11 1.5C61 55.5 50 62 50 62z" },
  home: { name: t("glyphs.home"), d: "M40 54l10-9 10 9M43 52v9h14v-9" },
  document: { name: t("glyphs.document"), d: "M41 47h18M41 53h18M41 59h12" },
  download: { name: t("glyphs.download"), d: "M50 44v16M43 54l7 7 7-7" },
  picture: { name: t("glyphs.picture"), d: "M40 62l7-8 5 5 4-4 6 7zM46 49a2.5 2.5 0 1 0 .1 0" },
  music: { name: t("glyphs.music"), d: "M47 61V47l12-3v14M47 61a3 3 0 1 1-3-3 3 3 0 0 1 3 3zM59 58a3 3 0 1 1-3-3 3 3 0 0 1 3 3z" },
  video: { name: t("glyphs.video"), d: "M40 48h14v12H40zM54 52l6-4v12l-6-4" },
  camera: { name: t("glyphs.camera"), d: "M40 49h5l2-3h6l2 3h5v13H40zM50 51a4 4 0 1 0 .1 0" },
  code: { name: t("glyphs.code"), d: "M45 46l-7 7 7 7M55 46l7 7-7 7" },
  terminal: { name: t("glyphs.terminal"), d: "M40 47l6 5-6 5M49 59h11" },
  server: { name: t("glyphs.server"), d: "M40 44h20v8H40zM40 55h20v8H40zM44 48h.1M44 59h.1" },
  database: { name: t("glyphs.database"), d: "M41 46c0-2 4-3.5 9-3.5s9 1.5 9 3.5-4 3.5-9 3.5-9-1.5-9-3.5zM41 46v14c0 2 4 3.5 9 3.5s9-1.5 9-3.5V46M41 53c0 2 4 3.5 9 3.5s9-1.5 9-3.5" },
  gear: { name: t("glyphs.gear"), d: "M50 48a5 5 0 1 0 .1 0M50 41v4M50 61v4M38 53h4M58 53h4M41.5 44.5l2.8 2.8M55.7 58.7l2.8 2.8M41.5 61.5l2.8-2.8M55.7 47.3l2.8-2.8" },
  cloud: { name: t("glyphs.cloud"), d: "M43 60h15a6 6 0 0 0 0-12 8 8 0 0 0-15-1 6.5 6.5 0 0 0 0 13z" },
  globe: { name: t("glyphs.globe"), d: "M50 44a8 8 0 1 0 .1 0M42 52h16M50 44c3 3 3 13 0 16M50 44c-3 3-3 13 0 16" },
  lock: { name: t("glyphs.lock"), d: "M42 51h16v12H42zM45 51v-4a5 5 0 0 1 10 0v4" },
  box: { name: t("glyphs.package"), d: "M40 48l10-5 10 5v11l-10 5-10-5zM40 48l10 5 10-5M50 53v11" },
  archive: { name: t("glyphs.archive"), d: "M40 44h20v5H40zM42 49v14h16V49M47 54h6" },
  book: { name: t("glyphs.book"), d: "M50 47c-3-2-7-2-10-1v15c3-1 7-1 10 1 3-2 7-2 10-1V46c-3-1-7-1-10 1zM50 47v15" },
  briefcase: { name: t("glyphs.work"), d: "M40 49h20v13H40zM46 49v-3h8v3M40 55h20" },
  game: { name: t("glyphs.game"), d: "M42 49h16a4 4 0 0 1 4 4v3a4 4 0 0 1-7 2l-2-2h-6l-2 2a4 4 0 0 1-7-2v-3a4 4 0 0 1 4-4zM45 51v4M43 53h4M55 53h.1M58 53h.1" },
  bolt: { name: t("glyphs.bolt"), d: "M52 42l-9 13h7l-2 10 9-13h-7z" },
  flag: { name: t("glyphs.flag"), d: "M42 64V43M42 44h15l-3 5 3 5H42" },
  tag: { name: t("glyphs.tag"), d: "M41 44h9l11 11-9 9-11-11zM45 48h.1" },
};

const [prefs, setPrefs] = createSignal<FolderPrefs>({ sections: null, looks: {} });

export async function loadFolderPrefs() {
  const p = await api.getPref<Partial<FolderPrefs>>("folders").catch(() => ({}) as Partial<FolderPrefs>);
  setPrefs({ sections: Array.isArray(p.sections) ? p.sections : null, looks: p.looks ?? {} });
}

let saveTimer = 0;
function update(fn: (p: FolderPrefs) => FolderPrefs) {
  setPrefs(fn);
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => api.putPref("folders", prefs()).catch(() => {}), 300);
}

const defaultSections = (): SidebarSection[] => [
  { id: "favorites", name: t("sidebar.favorites"), items: [homeDir()] },
  { id: "system", name: t("sidebar.system"), items: ["/etc", "/var/log", "/tmp"] },
];

// the default sections are saved with the name they had in the language of the
// moment: not renamed by the user, they follow the language
const DEFAULT_NAMES: Record<string, string[]> = { favorites: ["Favorites", "Favoris"], system: ["System", "Système"] };
export const sidebarSections = () =>
  (prefs().sections ?? defaultSections()).map((s) => (DEFAULT_NAMES[s.id]?.includes(s.name) ? { ...s, name: t(`sidebar.${s.id}`) } : s));

function setSections(fn: (s: SidebarSection[]) => SidebarSection[]) {
  update((p) => ({ ...p, sections: fn(structuredClone(p.sections ?? defaultSections())) }));
}

export const inSidebar = (path: string) => sidebarSections().some((s) => s.items.includes(path));

/** Add a folder to a section (at an index, or at the end); moves it if already elsewhere. */
export function addToSidebar(path: string, sectionId: string, at?: number) {
  setSections((ss) => {
    for (const s of ss) s.items = s.items.filter((p) => p !== path);
    const s = ss.find((x) => x.id === sectionId) ?? ss[0];
    if (!s) return [{ id: "favorites", name: t("sidebar.favorites"), items: [path] }];
    s.items.splice(at ?? s.items.length, 0, path);
    s.collapsed = false;
    return ss;
  });
}

export function removeFromSidebar(path: string) {
  setSections((ss) => ss.map((s) => ({ ...s, items: s.items.filter((p) => p !== path) })));
}

export function newSection(name: string, firstItem?: string) {
  const id = `s${Date.now().toString(36)}`;
  setSections((ss) => {
    if (firstItem) for (const s of ss) s.items = s.items.filter((p) => p !== firstItem);
    return [...ss, { id, name, items: firstItem ? [firstItem] : [] }];
  });
  return id;
}

export function renameSection(id: string, name: string) {
  setSections((ss) => ss.map((s) => (s.id === id ? { ...s, name } : s)));
}

export function deleteSection(id: string) {
  setSections((ss) => ss.filter((s) => s.id !== id));
}

export function toggleSection(id: string) {
  setSections((ss) => ss.map((s) => (s.id === id ? { ...s, collapsed: !s.collapsed } : s)));
}

export function moveSection(id: string, dir: -1 | 1) {
  setSections((ss) => {
    const i = ss.findIndex((s) => s.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ss.length) return ss;
    [ss[i], ss[j]] = [ss[j], ss[i]];
    return ss;
  });
}

export const lookOf = (path: string): FolderLook => prefs().looks[path] ?? {};

export function setLook(path: string, look: FolderLook) {
  update((p) => {
    const looks = { ...p.looks };
    if (!look.color && !look.icon) delete looks[path];
    else looks[path] = look;
    return { ...p, looks };
  });
}

/** Keep the sidebar and looks in step when a folder is renamed or moved. */
export function folderMoved(from: string, to: string) {
  const moved = (p: string) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p);
  const p = prefs();
  const touches = Object.keys(p.looks).some((k) => moved(k) !== k) || (p.sections ?? []).some((s) => s.items.some((i) => moved(i) !== i));
  if (!touches) return;
  update((p) => ({
    sections: p.sections?.map((s) => ({ ...s, items: s.items.map(moved) })) ?? null,
    looks: Object.fromEntries(Object.entries(p.looks).map(([k, v]) => [moved(k), v])),
  }));
}
