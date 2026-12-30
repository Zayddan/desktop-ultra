// Sends files in requests small enough for any proxy on the way: Cloudflare
// takes 100 MB at most, nginx 1 MB unless told otherwise, others cut a request
// that lasts. The size adapts: down when a request is refused or cut, up while
// they go fast. The server's side is internal/worker/upload.go.

/** file or folder to upload; path is relative to the destination */
export interface UploadItem {
  path: string;
  file?: File;
}

/** one request: small files together, or a chunk of a big one */
export interface UploadPart {
  items: UploadItem[];
  bytes: number;
  chunk?: { path: string; blob: Blob; offset: number; size: number };
}

const MB = 1024 * 1024;
const FIRST = 8 * MB;
const MAX = 64 * MB;
const MIN = MB / 4;
const TOGETHER = 500;
const TRIES = 10;
/** requests in a row that went through before trying bigger than what was cut */
const STREAK = 16;

/** even the smallest request is refused */
export class TooBig extends Error {}

const status = (e: unknown) => (e as { status?: number }).status;

/** no answer, or one from a proxy that didn't get the server's */
const passing = (e: unknown) => [0, 408, 429, 502, 503, 504, 520, 521, 522, 523, 524].includes(status(e) ?? -1);

type Wait = (ms: number) => Promise<unknown>;
const sleep: Wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Tries again while the connection is down, for about two minutes. */
export async function persist<T>(run: () => Promise<T>, wait: Wait = sleep): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await run();
    } catch (e) {
      if (!passing(e) || tries >= TRIES) throw e;
      await wait(Math.min(1000 * 2 ** tries, 15_000));
    }
  }
}

/** The server takes a path it already has for the same request sent again: files from two folders can share a name. */
function unique(items: UploadItem[]) {
  const seen = new Set<string>();
  return items.map((it) => {
    if (!it.file) return it;
    const [, stem, ext] = it.path.match(/^(.*?[^/])(\.[^./]*)?$/s) ?? [, it.path, ""];
    let path = it.path;
    for (let n = 2; seen.has(path); n++) path = `${stem} (${n})${ext ?? ""}`;
    seen.add(path);
    return path === it.path ? it : { ...it, path };
  });
}

export async function sendInParts(
  all: UploadItem[],
  send: (part: UploadPart, onSent: (bytes: number) => void) => Promise<void>,
  onProgress: (loaded: number) => void,
  wait: Wait = sleep
) {
  const items = unique(all);
  let size = FIRST;
  let most = MAX;
  let refusedAt = Infinity;
  let streak = 0;
  let done = 0;
  let next = 0; // item
  let offset = 0; // in a file sent in chunks

  const part = (): UploadPart => {
    const { path, file } = items[next];
    if (file && file.size - offset > 0 && (offset || file.size > size)) {
      const blob = file.slice(offset, offset + size);
      return { items: [], bytes: blob.size, chunk: { path, blob, offset, size: file.size } };
    }
    const together: UploadItem[] = [];
    let bytes = 0;
    for (const it of items.slice(next, next + TOGETHER)) {
      const n = it.file?.size ?? 0;
      if (together.length && bytes + n > size) break;
      together.push(it);
      bytes += n;
    }
    return { items: together, bytes };
  };

  while (next < items.length) {
    const p = await persist(async () => {
      for (;;) {
        const p = part();
        const started = Date.now();
        let sent = 0;
        try {
          await send(p, (n) => {
            sent = Math.min(n, p.bytes);
            onProgress(done + sent);
          });
          const took = Date.now() - started;
          if (++streak % STREAK === 0) most = Math.min(MAX, most * 2, refusedAt / 2);
          if (took < 3000) size = Math.min(most, size * 2);
          else if (took > 20_000) size = Math.max(MIN, size / 2);
          return p;
        } catch (e) {
          onProgress(done);
          const refused = status(e) === 413;
          if (refused && size <= MIN) throw new TooBig();
          // cut on the way: maybe it lasted too long for a proxy
          if (refused) refusedAt = size;
          if (refused || (sent && passing(e))) {
            size = most = Math.max(MIN, size / 2);
            streak = 0;
          }
          if (!refused) throw e;
        }
      }
    }, wait);
    done += p.bytes;
    onProgress(done);
    if (!p.chunk) next += p.items.length;
    else if ((offset += p.bytes) >= p.chunk.size) {
      next++;
      offset = 0;
    }
  }
}
