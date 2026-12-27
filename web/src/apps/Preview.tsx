// Preview: images (zoom, pan), video, audio and PDF, with ← → to step
// through the previewable files of the same folder.
import { createEffect, createMemo, createSignal, Match, Show, Switch } from "solid-js";
import { api, baseName, dirName, formatSize, previewKind, type Entry } from "../api";
import { IconBack, IconDownload, IconForward } from "../ui/icons";
import { toast } from "../ui/overlays";
import { provideState, provideTitle, requestClose, type WinState } from "../wm/store";
import { provideMenus } from "../wm/menus";
import { launch } from "./registry";
import { pickFile } from "../ui/filepicker";
import { t } from "../i18n";
import { keys } from "../ui/keys";

const ZOOMS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];

export default function Preview(props: { win: WinState }) {
  const [path, setPath] = createSignal<string>(() => props.win.props.path ?? "");

  createEffect(
    () => props.win.id,
    (id) => provideState(id, () => ({ path: path() }))
  );
  const [siblings, setSiblings] = createSignal<Entry[]>([]);
  /** null = fit to window */
  const [zoom, setZoom] = createSignal<number | null>(null);
  const [dims, setDims] = createSignal<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = createSignal(false);
  let stage: HTMLDivElement | undefined;
  let img: HTMLImageElement | undefined;

  const kind = () => previewKind(baseName(path()));
  const url = () => api.rawUrl(path());
  const index = createMemo(() => siblings().findIndex((e) => e.path === path()));
  const entry = () => siblings()[index()];

  createEffect(
    () => dirName(path()),
    (dir) => {
      if (!dir) return;
      api.list(dir).then(
        (l) => setSiblings(l.entries.filter((e) => !e.dir && previewKind(e.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))),
        () => setSiblings([])
      );
    }
  );

  createEffect(path, () => {
    setZoom(null);
    setDims(null);
    setFailed(false);
  });

  createEffect(
    () => props.win.id,
    (id) => provideTitle(id, () => baseName(path()))
  );

  function step(d: number) {
    const list = siblings();
    if (list.length < 2) return;
    const i = index() < 0 ? 0 : (index() + d + list.length) % list.length;
    setPath(list[i].path);
  }

  /** current scale, also in fit mode, so zooming starts from what is shown */
  function scale() {
    const z = zoom();
    if (z !== null || !img || !dims()) return z ?? 1;
    return img.clientWidth / dims()!.w;
  }
  function zoomBy(dir: 1 | -1) {
    const s = scale();
    const next = dir > 0 ? ZOOMS.find((z) => z > s + 0.001) : [...ZOOMS].reverse().find((z) => z < s - 0.001);
    if (next) setZoom(next);
  }

  createEffect(
    () => props.win.id,
    (id) =>
      provideMenus(id, () => {
        const image = kind() === "image";
        const many = siblings().length > 1;
        return [
          {
            label: t("menus.file"),
            items: () => [
              {
                label: t("editor.open"),
                hint: keys("Ctrl O"),
                action: async () => {
                  const p = await pickFile({ directory: path() ? dirName(path()) : undefined, accept: (e) => !!previewKind(e.name) });
                  if (p) setPath(p);
                },
              },
              "separator",
              { label: t("editor.showInFiles"), disabled: !path(), action: () => launch("files", { path: dirName(path()) }) },
              { label: t("file.download"), disabled: !path(), action: () => {
                  const a = document.createElement("a");
                  a.href = api.downloadUrl(path());
                  a.download = baseName(path());
                  a.click();
                },
              },
              "separator",
              { label: t("menubar.closeWindow"), action: () => requestClose(id) },
            ],
          },
          {
            label: t("menus.view"),
            items: () => [
              { label: t("preview.zoomIn"), hint: "+", disabled: !image, action: () => zoomBy(1) },
              { label: t("preview.zoomOut"), hint: "−", disabled: !image, action: () => zoomBy(-1) },
              { label: t("terminal.actual"), hint: "1", disabled: !image, action: () => setZoom(1) },
              { label: t("preview.zoomFit"), hint: "0", disabled: !image, checked: image && zoom() === null, action: () => setZoom(null) },
            ],
          },
          {
            label: t("menus.go"),
            items: () => [
              { label: t("preview.previous"), hint: "←", disabled: !many, action: () => step(-1) },
              { label: t("preview.next"), hint: "→", disabled: !many, action: () => step(1) },
            ],
          },
        ];
      })
  );

  function onKeyDown(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (t.tagName === "VIDEO" || t.tagName === "AUDIO") return;
    if (e.key === "ArrowRight") step(1);
    else if (e.key === "ArrowLeft") step(-1);
    else if (kind() !== "image") return;
    else if (e.key === "+" || e.key === "=") zoomBy(1);
    else if (e.key === "-") zoomBy(-1);
    else if (e.key === "0") setZoom(null);
    else if (e.key === "1") setZoom(1);
    else return;
    e.preventDefault();
  }

  function onWheel(e: WheelEvent) {
    if (kind() !== "image" || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1 : -1);
  }

  // drag to pan a zoomed image
  function onPointerDown(e: PointerEvent) {
    if (kind() !== "image" || zoom() === null || !stage || e.button !== 0) return;
    const el = stage;
    const sx = e.clientX + el.scrollLeft;
    const sy = e.clientY + el.scrollTop;
    el.setPointerCapture(e.pointerId);
    el.classList.add("panning");
    const move = (m: PointerEvent) => {
      el.scrollLeft = sx - m.clientX;
      el.scrollTop = sy - m.clientY;
    };
    const up = () => {
      el.classList.remove("panning");
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  }

  const zoomLabel = () => (zoom() === null ? t("preview.fit") : `${Math.round(zoom()! * 100)}%`);

  return (
    <div class="preview" tabindex={0} onKeyDown={onKeyDown} ref={(el) => setTimeout(() => el.focus())}>
      <div class="editor-bar" data-drag-region>
        <div class="editor-actions">
          <button class="seg" onClick={() => step(-1)} disabled={siblings().length < 2} title={`${t("preview.previous")} (←)`}>
            <IconBack size={14} />
          </button>
          <button class="seg" onClick={() => step(1)} disabled={siblings().length < 2} title={`${t("preview.next")} (→)`}>
            <IconForward size={14} />
          </button>
          <span class="editor-path">{index() >= 0 && siblings().length > 1 ? t("preview.position", { n: index() + 1, count: siblings().length }) : ""}</span>
        </div>
        <div class="editor-actions">
          <Show when={kind() === "image" && !failed()}>
            <button class="seg" onClick={() => zoomBy(-1)} title={t("preview.zoomOutTitle")}>
              −
            </button>
            <button class="seg preview-zoom" onClick={() => setZoom(zoom() === null ? 1 : null)} title={t("preview.fitTitle")}>
              {zoomLabel()}
            </button>
            <button class="seg" onClick={() => zoomBy(1)} title={t("preview.zoomInTitle")}>
              +
            </button>
          </Show>
          <a class="btn btn-small" href={api.downloadUrl(path())} download onClick={() => toast(t("editor.downloadStarted"))} title={t("file.download")}>
            <IconDownload size={14} />
          </a>
        </div>
      </div>

      <div
        ref={stage}
        class={["preview-stage", `preview-${kind()}`, { zoomed: zoom() !== null }]}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
      >
        <Show
          when={!failed()}
          fallback={
            <div class="placeholder">
              <p>{kind() === "image" ? t("preview.cantImage") : t("preview.cantPlay")}</p>
              <a class="btn btn-primary" href={api.downloadUrl(path())} download>
                <IconDownload /> {t("file.download")}
              </a>
            </div>
          }
        >
          <Switch>
            <Match when={kind() === "image"}>
              <img
                ref={img}
                src={url()}
                alt={baseName(path())}
                draggable="false"
                style={zoom() !== null && dims() ? { width: `${dims()!.w * zoom()!}px`, "max-width": "none", "max-height": "none" } : {}}
                onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                onError={() => setFailed(true)}
              />
            </Match>
            <Match when={kind() === "video"}>
              <video src={url()} controls autoplay onError={() => setFailed(true)} />
            </Match>
            <Match when={kind() === "audio"}>
              <div class="preview-audio">
                <div class="preview-note">♪</div>
                <div class="preview-name">{baseName(path())}</div>
                <audio src={url()} controls autoplay onError={() => setFailed(true)} />
              </div>
            </Match>
            <Match when={kind() === "pdf"}>
              <iframe class="app-frame preview-pdf" src={url()} title={baseName(path())} />
            </Match>
          </Switch>
        </Show>
      </div>

      <div class="statusbar">
        <span>
          {[dims() ? `${dims()!.w} × ${dims()!.h}` : "", entry() ? formatSize(entry()!.size) : ""].filter(Boolean).join(" · ")}
        </span>
        <span>
          <Show when={kind() === "image" && baseName(path()).toLowerCase().endsWith(".svg")}>
            <button class="link-btn" onClick={() => launch("editor", { path: path() })}>
              {t("preview.editText")}
            </button>
          </Show>
        </span>
      </div>
    </div>
  );
}
