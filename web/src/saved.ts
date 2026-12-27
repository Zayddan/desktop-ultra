// What the saved preferences hold, whatever version wrote them: a value that
// can't be used gives way to the default, and the others stay. Tested by
// web/test/saved.test.mjs, which is why nothing here imports the app.
import type { DesktopPrefs, UiPrefs } from "./state";
import type { FolderLook, SidebarSection } from "./folders";
import type { WidgetInst } from "./widgets";
import type { SavedWindow } from "./wm/store";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null);

const CHOICES: Obj = {
  theme: ["auto", "light", "dark"],
  weekStart: ["auto", "sunday", "monday", "saturday"],
};

/** Keys this version doesn't know are kept: a newer one may have saved them. */
export function savedUi(saved: unknown, defaults: UiPrefs): UiPrefs {
  const out: Obj = { ...defaults, ...obj(saved) };
  for (const [k, def] of Object.entries(defaults)) {
    const v = out[k];
    const choices = CHOICES[k] as unknown[] | undefined;
    if (Array.isArray(def)) out[k] = strings(v) ?? def;
    else if (typeof v !== typeof def || (choices && !choices.includes(v))) out[k] = def;
  }
  return out as unknown as UiPrefs;
}

export function savedDesktop(saved: unknown): DesktopPrefs {
  const s = obj(saved);
  const positions: DesktopPrefs["positions"] = {};
  for (const [k, p] of Object.entries(obj(s.positions))) if (isObj(p) && isNum(p.x) && isNum(p.y)) positions[k] = { x: p.x, y: p.y };
  return { positions, apps: strings(s.apps) ?? [] };
}

export function savedApps(saved: unknown) {
  const s = obj(saved);
  return { hidden: strings(s.hidden) ?? [], dock: strings(s.dock), phoneDock: strings(s.phoneDock) };
}

export function savedFolders(saved: unknown) {
  const s = obj(saved);
  const sections = Array.isArray(s.sections)
    ? s.sections
        .filter((x): x is SidebarSection => isObj(x) && typeof x.id === "string" && typeof x.name === "string")
        .map((x) => ({ ...x, items: strings(x.items) ?? [] }))
    : null;
  const looks = Object.fromEntries(Object.entries(obj(s.looks)).filter(([, l]) => isObj(l))) as Record<string, FolderLook>;
  return { sections, looks };
}

/** null: never saved */
export function savedWidgets(saved: unknown, sizes: string[]): WidgetInst[] | null {
  const items = obj(saved).items;
  if (!Array.isArray(items)) return null;
  return items
    .filter((w) => isObj(w) && typeof w.id === "string" && typeof w.kind === "string" && sizes.includes(w.size as string))
    .map((w) => ({ ...w, x: isNum(w.x) ? w.x : 24, y: isNum(w.y) ? w.y : 24 }));
}

/** knows: whether an app exists in this version */
export function savedWindows(saved: unknown, knows: (app: string) => boolean): SavedWindow[] {
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((w) => isObj(w) && typeof w.app === "string" && knows(w.app) && [w.x, w.y, w.w, w.h].every(isNum))
    .map((w) => ({ ...w, props: obj(w.props) }));
}
