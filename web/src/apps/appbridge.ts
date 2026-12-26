// The bridge between an app's sandboxed frame (its window or one of its
// widgets) and the desktop. The frame talks through postMessage; every call
// is checked against the permissions in the app's manifest, then the desktop
// makes the request itself.
import { api, ApiError, type AppInfo } from "../api";
import { confirmOverwrite, openEntry } from "../fileops";
import { installedApps, launchApp } from "../installed";
import { darkMode, homeDir, session } from "../state";
import { locale, t } from "../i18n";
import { askText, confirmAction, toast, type MenuItem } from "../ui/overlays";
import { provideMenus, type AppMenu } from "../wm/menus";
import { createSignal } from "solid-js";
import { pickFiles, pickFolder, pickSavePath } from "../ui/filepicker";
import { closeWindow, setWindowTitle } from "../wm/store";

export interface BridgeContext {
  id: string;
  /** in a window: its id and the file it was opened with */
  win?: { id: number; file?: () => string | undefined };
  /** in a widget: which one, and its size now */
  widget?: () => { id: string; size: string };
}

/** code: what an app may rely on, see "Errors" in docs/apps.md */
class BridgeError extends Error {
  constructor(public code: "no_permission" | "not_saved" | "invalid" | "unavailable", message: string) {
    super(message);
  }
}
const invalid = (message: string) => new BridgeError("invalid", message);

const str = (v: unknown, max = 4096) => {
  if (typeof v !== "string" || v.length > max) throw invalid("invalid argument");
  return v;
};
const absPath = (v: unknown) => {
  const p = str(v);
  if (!p.startsWith("/")) throw invalid("paths must be absolute");
  // no "." or ".." (access checks compare paths as written)
  if (p.split("/").slice(1).some((seg, i, all) => seg === "." || seg === ".." || (seg === "" && i < all.length - 1))) throw invalid("use a plain absolute path, without . or ..");
  return p.length > 1 ? p.replace(/\/$/, "") : p;
};

/** where backend.fetch goes: under the app's backend, never elsewhere in the API with the user's session */
export const backendURL = (id: string, raw: unknown) => {
  const path = str(raw, 2000).replace(/^\/+/, "");
  const base = `/api/apps/${encodeURIComponent(id)}/backend/`;
  if (/(^|\/)(\.|%2e){1,2}(\/|\?|#|$)|%2f|%5c|\\/i.test(path)) throw invalid("invalid backend path");
  const url = new URL(base + path, location.origin);
  if (url.origin !== location.origin || !url.pathname.startsWith(base)) throw invalid("invalid backend path");
  return url.pathname + url.search;
};

// What the user picked for an app in the file picker: it may use exactly
// that (a file, or a whole folder), even without the fs permissions. Kept
// until the page reloads. Links are followed before deciding: a link inside
// a chosen folder that leads elsewhere (~/project/keys -> ~/.ssh) doesn't
// open the way there.
interface Grant {
  path: string;
  write: boolean;
  /** a folder: everything inside too */
  tree: boolean;
  /** where path really is, once known */
  real?: string;
}
const grants = new Map<string, Grant[]>();
const grant = (id: string, g: Grant) => grants.set(id, [...(grants.get(id) ?? []), g]);
const covers = (base: string, tree: boolean, path: string) => (tree ? path === base || path.startsWith(base === "/" ? "/" : base + "/") : path === base);
const grantsFor = (id: string, path: string, write: boolean) => (grants.get(id) ?? []).filter((g) => covers(g.path, g.tree, path) && (!write || g.write));
const realOf = async (path: string) => (await api.realPath(path)).path;

const extList = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length < 20).map((x) => x.toLowerCase().replace(/^\./, "")) : undefined;

type ItemSpec = "-" | { id?: string; label: string; hint?: string; disabled?: boolean; checked?: boolean; items?: ItemSpec[] };
interface MenuSpec {
  label: string;
  items: ItemSpec[];
}
/** the desktop's own menus: an app can't replace or imitate them */
const RESERVED_MENUS = new Set(["window", "help"]);

function itemSpecs(v: unknown, depth: number): ItemSpec[] {
  if (!Array.isArray(v) || v.length > 60) throw invalid("menus: items is a list of at most 60");
  return v.map((it): ItemSpec => {
    if (it === "-") return "-";
    if (!it || typeof it !== "object") throw invalid('menus: an item is "-" or { id, label }');
    const o = it as Record<string, unknown>;
    const label = str(o.label, 60).trim();
    if (!label) throw invalid("menus: every item needs a label");
    const sub = o.items !== undefined;
    if (sub && depth > 0) throw invalid("menus: submenus can't have submenus");
    if (!sub && (typeof o.id !== "string" || !o.id || o.id.length > 100)) throw invalid(`menus: "${label}" needs an id`);
    return {
      id: sub ? undefined : (o.id as string),
      label,
      hint: typeof o.hint === "string" ? o.hint.slice(0, 30) : undefined,
      disabled: o.disabled === true,
      checked: typeof o.checked === "boolean" ? o.checked : undefined,
      items: sub ? itemSpecs(o.items, depth + 1) : undefined,
    };
  });
}

function menuSpecs(v: unknown): MenuSpec[] {
  if (!Array.isArray(v) || v.length > 8) throw invalid("menus: a list of at most 8 menus");
  return v.map((m) => {
    if (!m || typeof m !== "object") throw invalid("menus: a menu is { label, items }");
    const label = str((m as Record<string, unknown>).label, 30).trim();
    if (!label) throw invalid("menus: every menu needs a label");
    if (RESERVED_MENUS.has(label.toLowerCase()) || [t("menus.window"), t("menus.help")].some((r) => r.toLowerCase() === label.toLowerCase())) throw invalid(`menus: the ${label} menu belongs to the desktop`);
    return { label, items: itemSpecs((m as Record<string, unknown>).items, 0) };
  });
}

function toMenuItems(items: ItemSpec[], click: (id: string) => void): MenuItem[] {
  return items.map((it): MenuItem => {
    if (it === "-") return "separator";
    if (it.items) return { label: it.label, disabled: it.disabled, submenu: toMenuItems(it.items, click) };
    return { label: it.label, hint: it.hint, disabled: it.disabled, checked: it.checked, action: () => click(it.id!) };
  });
}

/** versions: what this frame last read or wrote, by path; menus: the window's menus, set by menus.set */
async function handle(ctx: BridgeContext, pl: AppInfo, method: string, p: Record<string, unknown>, versions: Map<string, string>, setMenus: (m: MenuSpec[] | null) => void): Promise<unknown> {
  const need = (perm: string) => {
    if (!pl.permissions?.includes(perm)) throw new BridgeError("no_permission", `permission "${perm}" not declared in manifest.json`);
  };
  /** fs.read / fs.write, or the user picked this path for the app */
  const allowed = async (path: string, write: boolean) => {
    if (path === file() && !write) return; // the file it was opened with
    const perm = write ? "fs.write" : "fs.read";
    if (pl.permissions?.includes(perm)) return; // the whole account anyway
    const gs = grantsFor(pl.id, path, write);
    if (!gs.length) need(perm);
    // where it really leads must be inside what was chosen, too
    const real = await realOf(path);
    for (const g of gs) {
      g.real ??= await realOf(g.path);
      if (covers(g.real, g.tree, real)) return;
    }
    throw new BridgeError("no_permission", `${path} is a link to ${real}, outside what you chose for ${pl.name}`);
  };
  const title = (fallback: string) => (typeof p.title === "string" && p.title ? str(p.title, 200) : fallback);
  const file = () => ctx.win?.file?.();
  const startDir = () => (typeof p.directory === "string" && p.directory ? absPath(p.directory) : undefined);
  const inWindow = () => {
    if (!ctx.win) throw new BridgeError("unavailable", `${method} is only available in the app's window`);
    return ctx.win;
  };
  switch (method) {
    case "app.info":
      return { id: pl.id, name: pl.name, version: pl.version, user: session()?.user.name, home: homeDir(), dark: darkMode(), locale: locale() };
    case "app.args":
      return { file: file() };
    case "app.setTitle":
      setWindowTitle(inWindow().id, str(p.title, 200) || pl.name);
      return null;
    case "menus.set":
      inWindow();
      setMenus(p.menus == null ? null : menuSpecs(p.menus));
      return null;
    case "app.close":
      closeWindow(inWindow().id);
      return null;
    case "app.open": {
      const f = typeof p.file === "string" ? absPath(p.file) : undefined;
      // the new window may read the file it opens with: only one this app may read already
      if (f) await allowed(f, false);
      launchApp(pl, f ? { file: f } : {});
      return null;
    }
    case "widget.info":
      if (!ctx.widget) throw new BridgeError("unavailable", "widget.info is only available in a widget");
      return ctx.widget();
    case "fs.list": {
      const path = absPath(p.path);
      await allowed(path, false);
      return api.list(path);
    }
    case "fs.stat": {
      const path = absPath(p.path);
      await allowed(path, false);
      return api.stat(path);
    }
    case "fs.read": {
      const path = absPath(p.path);
      await allowed(path, false); // the file it was opened with is always readable
      const r = await api.readVersion(path);
      versions.set(path, r.version);
      return r.text;
    }
    case "fs.write": {
      const path = absPath(p.path);
      await allowed(path, true);
      const text = str(p.text, 50 << 20);
      // a file this frame read is only replaced if nobody changed it since
      let expect = versions.get(path);
      for (;;) {
        try {
          const r = await api.writeVersion(path, text, expect);
          versions.set(path, r.version);
          return r.entry;
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 412)) throw e;
          if (!(await confirmOverwrite(path, e.code, { by: pl.name }))) throw new BridgeError("not_saved", `not saved: ${e.message}`);
          expect = undefined;
        }
      }
    }
    case "fs.mkdir": {
      const path = absPath(p.path);
      await allowed(path, true);
      return api.mkdir(path);
    }
    // the file picker: no permission needed, the user chooses (where it
    // starts grants nothing)
    case "dialog.open": {
      const paths = await pickFiles({ title: title(t("common.open")), message: pl.name, directory: startDir(), extensions: extList(p.extensions), multiple: p.multiple === true });
      if (!paths) return p.multiple === true ? [] : null;
      for (const path of paths) grant(pl.id, { path, write: false, tree: false });
      return p.multiple === true ? paths : paths[0];
    }
    case "dialog.save": {
      const path = await pickSavePath({ title: title(t("common.save")), message: pl.name, directory: startDir(), name: typeof p.name === "string" ? str(p.name, 255) : "" });
      if (path) grant(pl.id, { path, write: true, tree: false });
      return path;
    }
    case "dialog.folder": {
      const path = await pickFolder({ title: title(t("picker.chooseFolder")), message: pl.name, directory: startDir() });
      if (path) grant(pl.id, { path, write: true, tree: true });
      return path;
    }
    case "open": {
      need("open");
      openEntry(await api.stat(absPath(p.path)));
      return null;
    }
    case "notify":
      need("notify");
      toast(`${pl.name}: ${str(p.text, 300)}`);
      return null;
    case "dialog.prompt":
      need("dialog");
      return askText(str(p.title, 200), typeof p.value === "string" ? p.value : "", { message: typeof p.message === "string" ? p.message : undefined });
    case "dialog.confirm":
      need("dialog");
      return confirmAction(str(p.title, 200), typeof p.message === "string" ? p.message : "", typeof p.ok === "string" ? p.ok : "OK");
    case "clipboard.write":
      need("clipboard");
      await navigator.clipboard.writeText(str(p.text, 1 << 20));
      return null;
    case "backend.fetch": {
      need("backend");
      const url = backendURL(pl.id, p.path);
      const m = typeof p.method === "string" ? p.method.toUpperCase() : "GET";
      if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(m)) throw invalid("invalid method");
      const headers: Record<string, string> = { "X-Desktop-Ultra": "1" };
      if (typeof p.contentType === "string") headers["Content-Type"] = p.contentType;
      // a redirect from the backend would carry the session elsewhere in the API
      const res = await fetch(url, {
        method: m,
        headers,
        body: typeof p.body === "string" ? p.body : undefined,
        credentials: "same-origin",
        redirect: "error",
      });
      return { status: res.status, contentType: res.headers.get("Content-Type") ?? "", body: await res.text() };
    }
  }
  throw new BridgeError("unavailable", `unknown method ${method}`);
}

/** Post an event or reply to the frame (opaque origin: "*" is the only target). */
export const postToFrame = (frame: HTMLIFrameElement | undefined, msg: unknown) => frame?.contentWindow?.postMessage(msg, "*");

/** Answer the frame's calls. Returns the cleanup. */
export function connectFrame(frame: () => HTMLIFrameElement | undefined, ctx: BridgeContext) {
  const versions = new Map<string, string>();
  const [menus, setMenus] = createSignal<MenuSpec[] | null>(null);
  const click = (id: string) => postToFrame(frame(), { du: 1, event: "menu", data: { id } });
  const offMenus = ctx.win
    ? provideMenus(ctx.win.id, () => menus()?.map((m): AppMenu => ({ label: m.label, items: () => toMenuItems(m.items, click) })) ?? [])
    : () => {};
  const onMessage = async (e: MessageEvent) => {
    const f = frame();
    if (!f || e.source !== f.contentWindow) return;
    const m = e.data;
    if (!m || typeof m !== "object" || m.du !== 1) return;
    if (m.ready) {
      postToFrame(f, { du: 1, event: "locale", data: { locale: locale() } });
      postToFrame(f, { du: 1, event: "theme", data: { dark: darkMode() } });
      if (ctx.widget) postToFrame(f, { du: 1, event: "widget", data: ctx.widget() });
      return;
    }
    if (typeof m.id !== "number" || typeof m.method !== "string") return;
    const pl = installedApps().find((p) => p.id === ctx.id);
    try {
      if (!pl) throw new Error(t("errors.app_gone"));
      const result = await handle(ctx, pl, m.method, m.params && typeof m.params === "object" ? m.params : {}, versions, setMenus);
      postToFrame(f, { du: 1, reply: m.id, result });
    } catch (err) {
      postToFrame(f, { du: 1, reply: m.id, error: err instanceof Error ? err.message : String(err), code: err instanceof ApiError || err instanceof BridgeError ? err.code : undefined });
    }
  };
  window.addEventListener("message", onMessage);
  return () => {
    window.removeEventListener("message", onMessage);
    offMenus();
  };
}
