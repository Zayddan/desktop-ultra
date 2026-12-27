// What takes space on a disk: the biggest items of a folder, one level at a
// time, from a mount point down.
import { createSignal, For, onSettled, Show } from "solid-js";
import { api, dirName, formatSize, type DiskUsage as Usage, type UsageItem } from "../api";
import { adminUnlocked, requestAdmin } from "../admin";
import { EntryIcon } from "../ui/fileicon";
import { errText } from "../ui/form";
import { IconBack, IconRefresh } from "../ui/icons";
import { rowKeys } from "../ui/focus";
import { openMenu } from "../ui/overlays";
import { launch } from "./registry";
import { t } from "../i18n";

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
    const mine = ++seq;
    const known = !refresh && cache.get(p);
    if (known) {
      setBusy(false);
      return setUsage(known);
    }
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
      ...(it.dir && !it.mount ? [{ label: t("diskusage.lookInside"), action: () => load(it.path) }] : []),
      { label: t("editor.showInFiles"), action: () => launch("files", { path: dirName(it.path), select: it.path }) },
      ...(it.dir ? [{ label: t("file.openInTerminal"), action: () => launch("terminal", { cwd: it.path }) }] : []),
    ]);
  }

  return (
    <div class="du-view">
      <div class="du-head">
        <button class="btn du-back" onClick={props.onClose} title={t("diskusage.back")}>
          <IconBack size={13} />
          {t("apps.disks.name")}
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
        <button class="btn" title={t("diskusage.recount")} disabled={busy()} onClick={() => load(path(), true)}>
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
            {t("diskusage.unreadable", { count: usage()!.unreadable })}
          </span>
          <button class="btn" onClick={unlock}>
            {t("diskusage.unlock")}
          </button>
        </div>
      </Show>
      <Show when={usage()?.partial}>
        <div class="banner">
          <span>{t("diskusage.tooLong")}</span>
        </div>
      </Show>

      <Show when={!busy()} fallback={<div class="placeholder">{t("diskusage.counting", { path: path() })}</div>}>
        <Show when={usage()}>
          {(u) => (
            <>
              <p class="du-total muted">
                {t("diskusage.sizeIn", { size: formatSize(u().size), path: u().path })}
              </p>
              <div class="du-list" onKeyDown={rowKeys}>
                <For each={u().items} keyed={(it) => it.path}>
                  {(it) => (
                    <div
                      data-row
                      tabindex="0"
                      role={it().dir && !it().mount ? "button" : "group"}
                      aria-label={`${it().name}, ${formatSize(it().size)}`}
                      class={["du-row", { clickable: it().dir && !it().mount }]}
                      onClick={() => open(it())}
                      onContextMenu={(e) => menu(e, it())}
                    >
                      <EntryIcon entry={{ name: it().name, path: it().path, dir: it().dir, link: false, size: it().size, mode: "", mtime: 0 }} size={22} />
                      <span class="du-name" title={it().path}>
                        {it().name}
                        <Show when={it().mount}>
                          <span class="muted"> · {t("diskusage.otherDisk")}</span>
                        </Show>
                      </span>
                      <span class="du-bar">
                        <span style={{ width: `${(it().size / top()) * 100}%` }} />
                      </span>
                      <span class="du-size num">{formatSize(it().size)}</span>
                      <span class="du-share num muted">{share(it().size)}</span>
                      <span class="du-files num muted">{it().dir && !it().mount && it().files ? t("diskusage.files", { count: it().files }) : ""}</span>
                    </div>
                  )}
                </For>
                <Show when={u().others}>
                  <div class="du-row du-others">
                    <span />
                    <span class="du-name muted">
                      {t("diskusage.more", { count: u().others })}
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
                  <div class="placeholder">{t("picker.empty")}</div>
                </Show>
              </div>
            </>
          )}
        </Show>
      </Show>
    </div>
  );
}
