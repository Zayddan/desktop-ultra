// Drag & drop between the desktop, Files windows, the Dock and the OS.
//
// Items dragged inside the app carry their paths in a private MIME type;
// files dragged from the user's computer arrive as dataTransfer.files.
import { createSignal } from "solid-js";
import type { UploadItem } from "./api";
import { moveTo, copyTo, upload } from "./fileops";

const MIME = "application/x-desktop-ultra-paths";

/** Paths being dragged right now (dataTransfer can't be read during dragover). */
export const [dragging, setDragging] = createSignal<string[] | null>(null);
/** Keys of the app shortcuts dragged from the desktop, for the Dock. */
export const [draggingApps, setDraggingApps] = createSignal<string[] | null>(null);

export function startDrag(e: DragEvent, paths: string[], extra?: Record<string, string>) {
  if (!e.dataTransfer) return;
  e.dataTransfer.effectAllowed = "copyMove";
  e.dataTransfer.setData(MIME, JSON.stringify(paths));
  e.dataTransfer.setData("text/plain", paths.join("\n"));
  for (const [k, v] of Object.entries(extra ?? {})) e.dataTransfer.setData(k, v);
  setDragging(paths);
}

export function endDrag() {
  setDragging(null);
  setDraggingApps(null);
}

export const isInternal = (e: DragEvent) => !!e.dataTransfer?.types.includes(MIME);
export const hasOsFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files") && !isInternal(e);
export const accepts = (e: DragEvent) => isInternal(e) || hasOsFiles(e);

export function draggedPaths(e: DragEvent): string[] {
  try {
    return JSON.parse(e.dataTransfer?.getData(MIME) || "[]");
  } catch {
    return [];
  }
}

/** Alt/Option while dropping copies instead of moving (like desktop OSes). */
export const wantsCopy = (e: DragEvent) => e.altKey || e.ctrlKey;

/** dragover handler for a folder target: allow and pick the cursor. */
export function allowDrop(e: DragEvent, target: string) {
  if (!accepts(e)) return false;
  const paths = dragging() ?? [];
  // can't drop a folder into itself or a descendant
  if (paths.some((p) => target === p || target.startsWith(p + "/"))) return false;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = hasOsFiles(e) || wantsCopy(e) ? "copy" : "move";
  return true;
}

/** Drop into folder `dest`: move/copy app items, upload OS files. */
export async function dropInto(e: DragEvent, dest: string) {
  e.preventDefault();
  e.stopPropagation();
  endDrag();
  if (isInternal(e)) {
    const paths = draggedPaths(e).filter((p) => p !== dest && !dest.startsWith(p + "/"));
    if (wantsCopy(e)) await copyTo(paths, dest);
    else await moveTo(paths, dest);
    return { kind: "internal" as const, paths };
  }
  const saved = await upload(await osDropItems(e), dest);
  return { kind: "upload" as const, paths: saved.map((s) => s.path) };
}

/** What was dropped from the computer, folders included with all they hold.
 *  Must be called before the drop handler's first await: the browser empties
 *  dataTransfer once the event is over. */
export function osDropItems(e: DragEvent): Promise<UploadItem[]> {
  const dt = e.dataTransfer;
  const entries = [...(dt?.items ?? [])].flatMap((it) => {
    const en = it.kind === "file" ? it.webkitGetAsEntry?.() : null;
    return en ? [en] : [];
  });
  if (!entries.length) return Promise.resolve([...(dt?.files ?? [])].map((f) => ({ path: f.name, file: f })));
  return (async () => {
    const out: UploadItem[] = [];
    for (const en of entries) await walk(en, "", out);
    return out;
  })();
}

async function walk(en: FileSystemEntry, prefix: string, out: UploadItem[]) {
  const path = prefix + en.name;
  if (en.isFile) {
    const file = await new Promise<File>((res, rej) => (en as FileSystemFileEntry).file(res, rej));
    out.push({ path, file });
    return;
  }
  if (!en.isDirectory) return;
  out.push({ path });
  const reader = (en as FileSystemDirectoryEntry).createReader();
  // readEntries gives a folder's content in batches, until an empty one
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) break;
    for (const c of batch) await walk(c, path + "/", out);
  }
}
