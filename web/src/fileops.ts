// File operations shared by the desktop, Files windows, the Dock and search.
// Every mutation bumps fsVersion so all views refresh together.
import { createSignal, untrack } from "solid-js";
import { api, ApiError, baseName, dirName, isArchive, joinPath, previewKind, type Entry } from "./api";
import { persist, sendInParts, TooBig, type UploadItem } from "./upload";
import { bumpFs, clipboard, setClipboard, trashDir } from "./state";
import { withAdmin } from "./admin";
import { confirmAction, toast, toastError } from "./ui/overlays";
import { launch } from "./apps/registry";
import { t } from "./i18n";

export interface Upload {
  id: number;
  dir: string;
  files: File[];
  total: number;
  loaded: number;
  /** bytes a second, 0 until known */
  speed: number;
  /** the connection is down: it tries again */
  waiting: boolean;
  /** which file is being sent */
  file: () => number;
  cancel: () => void;
}
const [uploads, setUploads] = createSignal<Upload[]>([]);
export { uploads };
/** their details, under the menu bar */
export const [uploadsOpen, setUploadsOpen] = createSignal(false);
let lastUpload = 0;

export const inTrash = (path: string) => dirName(path) === trashDir();

async function run<T>(op: () => Promise<T>): Promise<T | undefined> {
  try {
    return await op();
  } catch (e) {
    toastError(e);
    return undefined;
  } finally {
    bumpFs();
  }
}

export function openEntry(e: Entry, opts: { newWindow?: boolean } = {}) {
  if (e.broken) return toast(t("fileops.aliasBroken"), "error");
  if (e.dir) {
    if (opts.newWindow !== false) launch("files", { path: e.path });
    return;
  }
  if (isArchive(e.name)) return void extract(e);
  launch(previewKind(e.name) ? "preview" : "editor", { path: e.path });
}

export function download(entries: Entry[]) {
  for (const e of entries) {
    const a = document.createElement("a");
    a.href = api.downloadUrl(e.path);
    a.download = e.dir ? `${e.name}.zip` : e.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
}

/** Create "untitled folder" (or "untitled folder 2"...) and return it. */
export const newFolder = (dir: string) => run(() => api.mkdir(joinPath(dir, t("file.untitledFolder")), { unique: true }));

export const newTextFile = (dir: string) => run(() => api.write(joinPath(dir, t("file.untitledText")), "", "unique"));

export async function rename(e: Entry, name: string) {
  name = name.trim();
  if (!name || name === e.name) return e;
  if (name.includes("/")) {
    toast(t("fileops.noSlash"), "error");
    return undefined;
  }
  return run(() => api.rename(e.path, joinPath(dirName(e.path), name)));
}

export async function moveTo(paths: string[], dest: string) {
  const todo = paths.filter((p) => dirName(p) !== dest && p !== dest);
  if (!todo.length) return;
  await run(() => api.move(todo, dest));
}

export const copyTo = (paths: string[], dest: string) => run(() => api.copy(paths, dest));

export const duplicate = (entries: Entry[]) =>
  run(async () => {
    for (const e of entries) await api.copy([e.path], dirName(e.path));
  });

// big folders take a while: say so if it isn't done at once
async function slow<T>(label: string, op: () => Promise<T>) {
  const t = setTimeout(() => toast(label), 1000);
  try {
    return await run(op);
  } finally {
    clearTimeout(t);
  }
}

export async function compress(entries: Entry[]) {
  const e = await slow(entries.length === 1 ? t("fileops.compressingOne", { name: entries[0].name }) : t("fileops.compressingMany", { count: entries.length }), () =>
    api.compress(entries.map((e) => e.path))
  );
  if (e?.skipped) toast(t("fileops.compressSkipped", { count: e.skipped, name: e.name }), "error");
  return e;
}

export const extract = (e: Entry) => slow(t("fileops.extracting", { name: e.name }), () => api.extract(e.path));

export async function moveToTrash(paths: string[]) {
  if (!paths.length) return;
  const r = await run(() => api.trash(paths));
  if (r !== undefined) toast(paths.length === 1 ? t("fileops.trashedOne", { name: baseName(paths[0]) }) : t("fileops.trashedMany", { count: paths.length }));
}

export async function deleteForever(paths: string[]) {
  if (!paths.length) return;
  const title = paths.length === 1 ? t("fileops.deleteOne", { name: baseName(paths[0]) }) : t("fileops.deleteMany", { count: paths.length });
  const ok = await confirmAction(title, t("fileops.cantUndo"), t("common.delete"), true);
  if (ok) await run(() => withAdmin(() => api.deleteTrashed(paths)));
}

export const putBack = (paths: string[]) => run(() => api.restore(paths));

export async function emptyTrash() {
  const ok = await confirmAction(
    t("fileops.emptyTrashTitle"),
    t("fileops.cantUndo"),
    t("dock.emptyTrashButton"),
    true
  );
  if (ok) await run(() => withAdmin(() => api.emptyTrash()));
}

export function copyToClipboard(paths: string[], mode: "copy" | "cut") {
  if (!paths.length) return;
  setClipboard({ mode, paths });
}

export async function paste(dest: string) {
  const cb = clipboard();
  if (!cb) return;
  if (cb.mode === "copy") await copyTo(cb.paths, dest);
  else {
    await moveTo(cb.paths, dest);
    setClipboard(null);
  }
}

/** Shows an upload in the menu bar, brought up to date twice a second. */
function follow(dir: string, files: File[], cancel: () => void) {
  const id = ++lastUpload;
  const total = files.reduce((n, f) => n + f.size, 0);
  const now = { loaded: 0, waiting: false };
  const seen: [number, number][] = [[Date.now(), 0]];
  const file = () => {
    let end = 0;
    const i = files.findIndex((f) => (end += f.size) > now.loaded);
    return i < 0 ? Math.max(0, files.length - 1) : i;
  };
  setUploads((all) => [...all, { id, dir, files, total, loaded: 0, speed: 0, waiting: false, file, cancel }]);
  const timer = setInterval(() => {
    seen.push([Date.now(), now.loaded]);
    if (seen.length > 16) seen.shift(); // the last 8 seconds
    const [t0, n0] = seen[0];
    const speed = seen.length > 3 ? Math.max(0, ((now.loaded - n0) * 1000) / (Date.now() - t0)) : 0;
    setUploads((all) => all.map((u) => (u.id === id ? { ...u, ...now, speed } : u)));
  }, 500);
  return {
    now,
    end: () => {
      clearInterval(timer);
      setUploads((all) => all.filter((u) => u.id !== id));
      if (!untrack(uploads).length) setUploadsOpen(false);
    },
  };
}

export async function upload(what: (File | UploadItem)[], dir: string) {
  const items = what.map((x) => (x instanceof File ? { path: x.name, file: x } : x));
  if (!items.length) return [];
  const stop = new AbortController();
  const shown = follow(dir, items.flatMap((it) => (it.file ? [it.file] : [])), () => stop.abort());
  const ask = (e: Event) => e.preventDefault();
  window.addEventListener("beforeunload", ask);
  let id = "";
  const leave = () => id && api.uploadDrop(id, true).catch(() => {});
  window.addEventListener("pagehide", leave);
  const wait = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      shown.now.waiting = true;
      const timer = setTimeout(resolve, ms);
      stop.signal.addEventListener("abort", () => (clearTimeout(timer), reject(stop.signal.reason)), { once: true });
    });
  try {
    id = (await persist(() => api.uploadBegin(dir), wait)).id;
    await sendInParts(
      items,
      (part, onSent) => api.uploadPart(id, part, onSent, stop.signal),
      (loaded) => {
        if (loaded > shown.now.loaded) shown.now.waiting = false;
        shown.now.loaded = loaded;
      },
      wait
    );
    return (await persist(() => api.uploadFinish(id), wait)).saved;
  } catch (e) {
    if (id) api.uploadDrop(id).catch(() => {});
    if (e instanceof TooBig) toastError(new ApiError(413, "a proxy refuses the upload", "upload_refused"));
    else if (!stop.signal.aborted) toastError(e);
    return [];
  } finally {
    window.removeEventListener("beforeunload", ask);
    window.removeEventListener("pagehide", leave);
    shown.end();
    bumpFs();
  }
}

export function pickAndUpload(dir: string, onDone?: (saved: Entry[]) => void) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.onchange = async () => {
    const saved = await upload([...(input.files ?? [])], dir);
    onDone?.(saved);
  };
  input.click();
}

/** Asked when a save finds the file changed (412 "changed") or deleted
 *  ("deleted") since it was read. by: the app saving, when it isn't one of
 *  the desktop's; saveAs: the window offers Save As. True: save anyway. */
export function confirmOverwrite(path: string, code?: string, opts: { by?: string; saveAs?: boolean } = {}) {
  const name = baseName(path);
  const by = opts.by ? "By" : "";
  return code === "deleted"
    ? confirmAction(t("fileops.deletedTitle", { name }), t(`fileops.deletedText${by}`, { app: opts.by ?? "" }), t("common.save"))
    : confirmAction(
        t(`fileops.changedTitle${by}`, { name, app: opts.by ?? "" }),
        t("fileops.changedText") + (opts.saveAs ? " " + t("fileops.keepBoth") : ""),
        t("fileops.replace"),
        true
      );
}
