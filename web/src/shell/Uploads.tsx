// The uploads under way: a ring in the menu bar, which opens their details.
import { For, onSettled, Show } from "solid-js";
import { baseName, formatDuration, formatSize } from "../api";
import { setUploadsOpen, uploads, uploadsOpen, type Upload } from "../fileops";
import { homeDir } from "../state";
import { confirmAction } from "../ui/overlays";
import { t } from "../i18n";

const percent = (loaded: number, total: number) => (total ? Math.min(100, (loaded / total) * 100) : 0);

function Details(props: { up: Upload }) {
  const at = () => props.up.file();
  const name = () => (props.up.files.length === 1 ? props.up.files[0].name : t("menubar.files", { count: props.up.files.length }));
  const folder = () => (props.up.dir === homeDir() ? t("uploads.home") : baseName(props.up.dir));
  const status = () => {
    const { waiting, speed, loaded, total } = props.up;
    if (waiting) return t("uploads.waiting");
    if (!speed) return t("uploads.starting");
    const left = (total - loaded) / speed;
    return left < 60 ? t("uploads.soon") : t("uploads.left", { time: formatDuration(left) });
  };

  async function cancel() {
    if (await confirmAction(t("uploads.cancelTitle", { name: name() }), t("uploads.cancelText"), t("uploads.stop"), true)) props.up.cancel();
  }

  return (
    <div class="cc-tile up-item">
      <div class="up-head">
        <div class="up-name">
          <strong title={name()}>{name()}</strong>
          <span class="muted">{t("uploads.to", { folder: folder() })}</span>
        </div>
        <button class="icon-btn" title={t("uploads.stopEllipsis")} aria-label={t("uploads.stopEllipsis")} onClick={cancel}>
          ✕
        </button>
      </div>
      <div class="up-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.floor(percent(props.up.loaded, props.up.total))} aria-label={name()}>
        <div style={{ width: `${percent(props.up.loaded, props.up.total)}%` }} />
      </div>
      <Show when={props.up.files.length > 1}>
        <div class="up-line">
          <span class="up-file">{props.up.files[at()].name}</span>
          <span>{t("uploads.nth", { n: at() + 1, count: props.up.files.length })}</span>
        </div>
      </Show>
      <div class="up-line">
        <span>{t("uploads.sizes", { loaded: formatSize(props.up.loaded), total: formatSize(props.up.total) })}</span>
        <Show when={props.up.speed && !props.up.waiting}>
          <span>{t("units.perSecond", { size: formatSize(props.up.speed) })}</span>
        </Show>
      </div>
      <div class={["up-line", { "up-waiting": props.up.waiting }]}>{status()}</div>
    </div>
  );
}

function Panel(props: { onClose: () => void }) {
  onSettled(() => {
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest(".up-panel, .mb-upload, .modal-backdrop")) props.onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".modal-backdrop") && props.onClose();
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  });
  return (
    <div class="control-center up-panel" role="dialog" aria-label={t("menubar.uploading")}>
      <For each={uploads()} keyed={(u) => u.id}>
        {(u) => <Details up={u()} />}
      </For>
    </div>
  );
}

export function UploadsItem() {
  const sum = (of: (u: Upload) => number) => uploads().reduce((n, u) => n + of(u), 0);
  return (
    <Show when={uploads().length}>
      <button class={["mb-item mb-upload", { open: uploadsOpen() }]} aria-expanded={uploadsOpen() ? "true" : "false"} title={t("menubar.uploading")} onClick={() => setUploadsOpen(!uploadsOpen())}>
        <span class="mb-upload-ring" style={{ "--p": `${percent(sum((u) => u.loaded), sum((u) => u.total))}` }} />
        {t("menubar.files", { count: sum((u) => u.files.length) })}
      </button>
      <Show when={uploadsOpen()}>
        <Panel onClose={() => setUploadsOpen(false)} />
      </Show>
    </Show>
  );
}
