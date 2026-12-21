// What takes space on a disk: the biggest items of a folder, one level at a
// time, from a mount point down.
import { createSignal, For, onSettled, Show } from "solid-js";
import { api, dirName, formatSize, type DiskUsage as Usage, type UsageItem } from "../api";
import { adminUnlocked, requestAdmin } from "../admin";
import { EntryIcon } from "../ui/fileicon";
import { errText } from "../ui/form";
import { IconBack, IconRefresh } from "../ui/icons";
import { openMenu } from "../ui/overlays";
import { launch } from "./registry";

export function DiskUsage(props: { mount: string; start?: string; onClose: () => void }) {
  const [path, setPath] = createSignal(props.start ?? props.mount);
  const [usage, setUsage] = createSignal<Usage | null>(null);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  // going back up is instant: what was counted is kept until Refresh
  const cache = new Map<string, Usage>();
  let seq = 0;

  async function load(p: string, refresh = false) {
    setPath(p);
    setError("");
    const known = !refresh && cache.get(p);
    if (known) return setUsage(known);
    const mine = ++seq;
    setBusy(true);
    setUsage(null);
    try {
      const u = await api.usage(p);
      cache.set(p, u);
      if (mine === seq) setUsage(u);
    } catch (e) {
      if (mine === seq) setError(errText(e));
    } finally {
      if (mine === seq) setBusy(false);
    }
  }

  onSettled(() => {
    load(path());
  });

  async function unlock() {
    if (!(await requestAdmin())) return;
    cache.clear();
    load(path(), true);
  }

  const crumbs = () => {
    const rel = path().slice(props.mount.length).split("/").filter(Boolean);
    const out = [{ name: props.mount, path: props.mount }];
    let acc = props.mount === "/" ? "" : props.mount;
    for (const part of rel) {
      acc += "/" + part;
      out.push({ name: part, path: acc });
    }
    return out;
  };

  const top = () => usage()?.items[0]?.size || 1;
  const share = (n: number) => {
    const total = usage()?.size || 1;
    const p = (n / total) * 100;
    return p >= 1 ? `${Math.round(p)}%` : p > 0 ? "<1%" : "";
  };

  function open(it: UsageItem) {
    if (it.dir && !it.mount) load(it.path);
  }

  function menu(e: MouseEvent, it: UsageItem) {
    openMenu(e, [
      ...(it.dir && !it.mount ? [{ label: "Look Inside", action: () => load(it.path) }] : []),
      { label: "Show in Files", action: () => launch("files", { path: dirName(it.path), select: it.path }) },
      ...(it.dir ? [{ label: "Open in Terminal", action: () => launch("terminal", { cwd: it.path }) }] : []),
    ]);
  }

  return (
    <div class="du-view">
      <div class="du-head">
        <button class="btn du-back" onClick={props.onClose} title="Back to Disks">
          <IconBack size={13} />
          Disks
        </button>
        <nav class="du-crumbs">
          <For each={crumbs()} keyed={(c) => c.path}>
            {(c, i) => (
              <>
                <Show when={i() > 0}>
                  <span class="muted">›</span>
                </Show>
                <button class={["du-crumb", { current: c().path === path() }]} onClick={() => load(c().path)}>
                  {c().name}
                </button>
              </>
            )}
          </For>
        </nav>
        <span class="toolbar-spacer" />
        <button class="btn" title="Count again" disabled={busy()} onClick={() => load(path(), true)}>
          <IconRefresh size={13} />
        </button>
      </div>

      <Show when={error()}>
        <div class="banner banner-err">
          <span>{error()}</span>
        </div>
      </Show>
      <Show when={usage()?.unreadable && !adminUnlocked()}>
        <div class="banner">
          <span>
            {usage()!.unreadable} folder{usage()!.unreadable === 1 ? "" : "s"} couldn't be read, so they count as empty.
          </span>
          <button class="btn" onClick={unlock}>
            Unlock to Count Everything…
          </button>
        </div>
      </Show>
      <Show when={usage()?.partial}>
        <div class="banner">
          <span>Counting took too long and stopped: sizes are lower than they really are.</span>
        </div>
      </Show>

      <Show when={!busy()} fallback={<div class="placeholder">Counting what's in {path()}… On a big disk this can take a minute.</div>}>
        <Show when={usage()}>
          {(u) => (
            <>
              <p class="du-total muted">
                {formatSize(u().size)} in {u().path}
              </p>
              <div class="du-list">
                <For each={u().items} keyed={(it) => it.path}>
                  {(it) => (
                    <div
                      class={["du-row", { clickable: it().dir && !it().mount }]}
                      onClick={() => open(it())}
                      onContextMenu={(e) => menu(e, it())}
                    >
                      <EntryIcon entry={{ name: it().name, path: it().path, dir: it().dir, link: false, size: it().size, mode: "", mtime: 0 }} size={22} />
                      <span class="du-name" title={it().path}>
                        {it().name}
                        <Show when={it().mount}>
                          <span class="muted"> · another disk</span>
                        </Show>
                      </span>
                      <span class="du-bar">
                        <span style={{ width: `${(it().size / top()) * 100}%` }} />
                      </span>
                      <span class="du-size num">{formatSize(it().size)}</span>
                      <span class="du-share num muted">{share(it().size)}</span>
                      <span class="du-files num muted">{it().dir && !it().mount && it().files ? `${it().files.toLocaleString()} file${it().files === 1 ? "" : "s"}` : ""}</span>
                    </div>
                  )}
                </For>
                <Show when={u().others}>
                  <div class="du-row du-others">
                    <span />
                    <span class="du-name muted">
                      {u().others} more item{u().others === 1 ? "" : "s"}
                    </span>
                    <span class="du-bar">
                      <span style={{ width: `${(u().othersSize / top()) * 100}%` }} />
                    </span>
                    <span class="du-size num">{formatSize(u().othersSize)}</span>
                    <span class="du-share num muted">{share(u().othersSize)}</span>
                    <span />
                  </div>
                </Show>
                <Show when={!u().items.length}>
                  <div class="placeholder">This folder is empty.</div>
                </Show>
              </div>
            </>
          )}
        </Show>
      </Show>
    </div>
  );
}
