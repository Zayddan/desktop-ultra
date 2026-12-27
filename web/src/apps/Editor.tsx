import { createEffect, createSignal, onSettled, Show, untrack } from "solid-js";
import { api, ApiError, baseName, dirName } from "../api";
import { askToSave, toast, toastError } from "../ui/overlays";
import { IconDownload } from "../ui/icons";
import { onWindowClose, provideState, provideTitle, requestClose, setCloseGuard, setWindowProps, windowTitle, type WinState } from "../wm/store";
import { newKey } from "../wm/session";
import { provideMenus } from "../wm/menus";
import { launch } from "./registry";
import { pickFile, pickSavePath } from "../ui/filepicker";
import { bumpFs, uiPrefs } from "../state";
import { confirmOverwrite } from "../fileops";
import { t } from "../i18n";
import { keys } from "../ui/keys";

// the whole text is sent each time: a big file waits longer between sends
const draftDelay = (size: number) => (size < 100_000 ? 800 : Math.min(10_000, 800 + (size / 1_000_000) * 9_200));

export default function Editor(props: { win: WinState }) {
  const [path, setPath] = createSignal<string | null>(() => props.win.props.path ?? null);
  const [text, setText] = createSignal("");
  const [saved, setSaved] = createSignal("");
  const [state, setState] = createSignal<"loading" | "ready" | "error">("loading");
  const [error, setError] = createSignal("");
  const [binary, setBinary] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [wrap, setWrap] = createSignal(true);
  // version of the file on disk that `saved` matches
  let version = "";
  // a text area only knows \n: how the file on disk marks its lines, and
  // whether it starts with a byte order mark, is put back on saving
  let crlf = false;
  let bom = false;
  const forDisk = (s: string) => (bom ? "\uFEFF" : "") + (crlf ? s.replace(/\n/g, "\r\n") : s);
  let gone = false;
  const dirty = () => text() !== saved();

  async function load(p: string) {
    setState("loading");
    try {
      const r = await api.readVersion(p, { keepBom: true });
      version = r.version;
      bom = r.text.startsWith("\uFEFF");
      crlf = /\r\n/.test(r.text) && !/(^|[^\r])\n/.test(r.text);
      const text = (bom ? r.text.slice(1) : r.text).replace(/\r\n?/g, "\n");
      setText(text);
      setSaved(text);
      setState("ready");
    } catch (e) {
      gone = e instanceof ApiError && e.status === 404;
      setError(e instanceof Error ? e.message : String(e));
      setBinary(e instanceof ApiError && (e.status === 415 || e.status === 413));
      setState("error");
    }
  }

  let area: HTMLTextAreaElement | undefined;

  /** false when it wasn't saved: refused, or given up on the way */
  async function save(asNew = false): Promise<boolean> {
    if (saving()) return false;
    let p = path();
    if (!p || asNew) {
      const chosen = await pickSavePath({ name: p ? baseName(p) : "untitled.txt", directory: p ? dirName(p) : undefined });
      if (!chosen) return false;
      p = chosen;
    }
    const content = text();
    // a path picked in the save dialog was already confirmed there
    let expect = p === path() ? version : "";
    setSaving(true);
    try {
      for (;;) {
        try {
          version = (await api.writeVersion(p, forDisk(content), expect || undefined)).version;
          break;
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 412) || !(await confirmOverwrite(p, e.code, { saveAs: true }))) throw e;
          expect = "";
        }
      }
      setPath(p);
      setSaved(content);
      bumpFs();
      return true;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 412)) toastError(e);
      return false;
    } finally {
      setSaving(false);
    }
  }

  /** Open another file: here if this window is an empty, untouched document, else in a new one. */
  async function openFile() {
    const p = await pickFile({ directory: path() ? dirName(path()!) : undefined });
    if (!p) return;
    if (!path() && !text()) load(p).then(() => setPath(p));
    else launch("editor", { path: p });
  }

  // Unsaved text goes to the server as a draft, so a reload or another
  // computer gets it back. Closing the window drops it.
  let draftId = untrack(() => props.win.props.draft as string | undefined);
  let draftChecked = !draftId;
  let draftKept = false;
  if (!draftId) {
    const id = newKey();
    draftId = id;
    onSettled(() => setWindowProps(props.win.id, { draft: id }));
  }

  async function open(p: string | undefined) {
    if (p) await load(p);
    else setState("ready");
    if (draftChecked) return;
    draftChecked = true;
    const d = await api.getDraft(draftId!).catch(() => null);
    if (!d || d.path !== (p ?? null)) return;
    // the file was deleted: what was typed in it is still here
    if (state() === "error" && gone) setState("ready");
    else if (state() !== "ready") return;
    draftKept = true;
    setText(d.text);
    // saving checks the file didn't change since the draft began
    if (p) version = d.version;
  }

  createEffect(
    () => props.win.props.path as string | undefined,
    (p) => void open(p)
  );

  createEffect(
    () => (state() === "ready" && draftChecked ? { text: text(), dirty: dirty() && uiPrefs.restoreWindows, path: path() } : null),
    (cur) => {
      if (!cur) return;
      const timer = setTimeout(() => {
        if (cur.dirty) {
          draftKept = true;
          api.putDraft(draftId!, { path: cur.path, text: cur.text, version }).catch(() => {});
        } else if (draftKept) {
          draftKept = false;
          api.deleteDraft(draftId!).catch(() => {});
        }
      }, draftDelay(cur.text.length));
      return () => clearTimeout(timer);
    }
  );

  // Per-window hooks: derived title + "unsaved changes" guard on close.
  createEffect(
    () => props.win.id,
    (id) => {
      const dropTitle = provideTitle(id, () => `${path() ? baseName(path()!) : t("editor.untitled")}${dirty() ? ` — ${t("editor.edited")}` : ""}`);
      const dropState = provideState(id, () => ({ path: path() ?? undefined }));
      const dropClose = onWindowClose(id, () => {
        if (draftKept) api.deleteDraft(draftId!).catch(() => {});
      });
      setCloseGuard(id, async () => {
        if (!dirty()) return true;
        const answer = await askToSave(t("editor.unsavedTitle", { name: path() ? baseName(path()!) : t("editor.untitled") }), t("editor.unsavedText"));
        return answer === "save" ? save() : answer === "discard";
      });
      return () => {
        dropTitle();
        dropState();
        dropClose();
        setCloseGuard(id, null);
      };
    }
  );

  createEffect(
    () => props.win.id,
    (id) =>
      provideMenus(id, () => {
        const ready = state() === "ready";
        const edit = (cmd: string) => () => {
          area?.focus();
          document.execCommand(cmd);
        };
        return [
          {
            label: t("menus.file"),
            items: () => [
              { label: t("menubar.newTextDocument"), action: () => launch("editor") },
              "separator",
              { label: t("editor.open"), hint: keys("Ctrl O"), action: openFile },
              "separator",
              { label: t("common.save"), hint: keys("Ctrl S"), disabled: !ready || saving() || (!dirty() && !!path()), action: () => save() },
              { label: t("editor.saveAs"), disabled: !ready || saving(), action: () => save(true) },
              { label: t("editor.showInFiles"), disabled: !path(), action: () => launch("files", { path: dirName(path()!) }) },
              "separator",
              { label: t("menubar.closeWindow"), action: () => requestClose(id) },
            ],
          },
          {
            label: t("menus.edit"),
            items: () => [
              { label: t("edit.undo"), hint: keys("Ctrl Z"), disabled: !ready, action: edit("undo") },
              { label: t("edit.redo"), hint: keys("Ctrl Shift Z"), disabled: !ready, action: edit("redo") },
              "separator",
              { label: t("edit.cut"), hint: keys("Ctrl X"), disabled: !ready, action: edit("cut") },
              { label: t("edit.copy"), hint: keys("Ctrl C"), disabled: !ready, action: edit("copy") },
              {
                label: t("edit.paste"),
                hint: keys("Ctrl V"),
                disabled: !ready,
                action: async () => {
                  area?.focus();
                  try {
                    document.execCommand("insertText", false, await navigator.clipboard.readText());
                  } catch {}
                },
              },
              { label: t("edit.selectAll"), hint: keys("Ctrl A"), disabled: !ready, action: () => (area?.focus(), area?.select()) },
            ],
          },
          {
            label: t("menus.view"),
            items: () => [{ label: t("editor.wrapMenu"), checked: wrap(), action: () => setWrap((w) => !w) }],
          },
        ];
      })
  );

  function onKeyDown(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      save();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
      e.preventDefault();
      openFile();
    } else if (e.key === "Tab" && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const ta = e.currentTarget as HTMLTextAreaElement;
      ta.setRangeText("\t", ta.selectionStart, ta.selectionEnd, "end");
      setText(ta.value);
    }
  }

  const lines = () => text().split("\n").length;
  const words = () => (text().trim() ? text().trim().split(/\s+/).length : 0);

  return (
    <div class="editor">
      <div class="editor-bar" data-drag-region>
        <span class="editor-path" title={path() ?? ""}>
          {path() ? dirName(path()!) : t("editor.notSaved")}
        </span>
        <div class="editor-actions">
          <button class={["seg", { on: wrap() }]} aria-pressed={wrap() ? "true" : "false"} onClick={() => setWrap((w) => !w)} title={t("editor.wrapTitle")}>
            {t("editor.wrap")}
          </button>
          <button class="btn btn-small btn-primary" onClick={() => save()} disabled={state() !== "ready" || saving() || (!dirty() && !!path())}>
            {saving() ? t("editor.saving") : t("common.save")}
          </button>
        </div>
      </div>
      <Show when={state() === "ready"}>
        <textarea ref={area} data-bwignore="true" data-1p-ignore="true" data-lpignore="true"
          class="editor-area"
          value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
          aria-label={windowTitle(props.win)}
          data-focus-first
          onKeyDown={onKeyDown}
          spellcheck={false}
          autocapitalize="off"
          autocomplete="off"
          wrap={wrap() ? "soft" : "off"}
        />
      </Show>
      <Show when={state() === "loading"}>
        <div class="placeholder">{t("common.loading")}</div>
      </Show>
      <Show when={state() === "error"}>
        <div class="placeholder">
          <p>{binary() ? t("editor.cantOpen") : t("editor.openFailed", { error: error() })}</p>
          <Show when={binary() && path()}>
            <a class="btn btn-primary" href={api.downloadUrl(path()!)} download onClick={() => toast(t("editor.downloadStarted"))}>
              <IconDownload /> {t("file.download")}
            </a>
          </Show>
        </div>
      </Show>
      <div class="statusbar">
        <span>{state() === "ready" ? [t("editor.lines", { count: lines() }), t("editor.words", { count: words() }), t("editor.chars", { count: text().length })].join(" · ") : ""}</span>
        <span>{saving() ? t("editor.saving") : dirty() ? t("editor.edited") : path() ? t("editor.saved") : ""}</span>
      </div>
    </div>
  );
}
