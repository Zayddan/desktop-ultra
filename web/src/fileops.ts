// File operations shared by the desktop, Files windows, the Dock and search.
// Every mutation bumps fsVersion so all views refresh together.
import { createSignal } from "solid-js";
import { api, baseName, dirName, isArchive, joinPath, previewKind, type Entry, type UploadItem } from "./api";
import { bumpFs, clipboard, setClipboard, trashDir } from "./state";
import { confirmAction, toast, toastError } from "./ui/overlays";
import { launch } from "./apps/registry";

export const [uploading, setUploading] = createSignal<{ loaded: number; total: number; count: number } | null>(null);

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
  if (e.broken) return toast("This alias's original item can't be found.", "error");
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
export const newFolder = (dir: string) => run(() => api.mkdir(joinPath(dir, "untitled folder"), { unique: true }));

export const newTextFile = (dir: string) => run(() => api.write(joinPath(dir, "untitled.txt"), "", "unique"));

export async function rename(e: Entry, name: string) {
  name = name.trim();
  if (!name || name === e.name) return e;
  if (name.includes("/")) {
    toast("A name can't contain “/”.", "error");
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

export const compress = (entries: Entry[]) =>
  slow(entries.length === 1 ? `Compressing “${entries[0].name}”…` : `Compressing ${entries.length} items…`, () =>
    api.compress(entries.map((e) => e.path))
  );

export const extract = (e: Entry) => slow(`Extracting “${e.name}”…`, () => api.extract(e.path));

export async function moveToTrash(paths: string[]) {
  if (!paths.length) return;
  const r = await run(() => api.trash(paths));
  if (r !== undefined) toast(paths.length === 1 ? `“${baseName(paths[0])}” moved to Trash` : `${paths.length} items moved to Trash`);
}

export async function deleteForever(paths: string[]) {
  if (!paths.length) return;
  const what = paths.length === 1 ? `“${baseName(paths[0])}”` : `these ${paths.length} items`;
  const ok = await confirmAction(`Are you sure you want to delete ${what} immediately?`, "You can't undo this action.", "Delete", true);
  if (ok) await run(() => api.remove(paths));
}

export const putBack = (paths: string[]) => run(() => api.restore(paths));

export async function emptyTrash() {
  const ok = await confirmAction(
    "Are you sure you want to permanently erase the items in the Trash?",
    "You can't undo this action.",
    "Empty Trash",
    true
  );
  if (ok) await run(() => api.emptyTrash());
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

export async function upload(what: (File | UploadItem)[], dir: string) {
  const items = what.map((x) => (x instanceof File ? { path: x.name, file: x } : x));
  if (!items.length) return [];
  const files = items.flatMap((it) => (it.file ? [it.file] : []));
  const total = files.reduce((n, f) => n + f.size, 0);
  setUploading({ loaded: 0, total, count: files.length });
  try {
    const saved = await api.upload(dir, items, (loaded, t) => setUploading({ loaded, total: t, count: files.length }));
    return saved;
  } catch (e) {
    toastError(e);
    return [];
  } finally {
    setUploading(null);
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
  const opener = opts.by ? `${opts.by} opened it` : "you opened it";
  return code === "deleted"
    ? confirmAction(`“${name}” was deleted`, `It was deleted after ${opener}. Save it again?`, "Save")
    : confirmAction(
        `“${name}” was changed since ${opener}`,
        `Someone else, another window or a program saved it in the meantime. Saving now replaces their changes.${opts.saveAs ? " To keep both, cancel and use Save As…" : ""}`,
        "Replace",
        true
      );
}
