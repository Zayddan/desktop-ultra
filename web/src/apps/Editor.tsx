import { createEffect, createSignal, Show } from "solid-js";
import { api, ApiError, baseName, dirName } from "../api";
import { confirmAction, toast, toastError } from "../ui/overlays";
import { IconDownload } from "../ui/icons";
import { provideTitle, requestClose, setCloseGuard, type WinState } from "../wm/store";
import { provideMenus } from "../wm/menus";
import { launch } from "./registry";
import { pickFile, pickSavePath } from "../ui/filepicker";
import { bumpFs } from "../state";
import { confirmOverwrite } from "../fileops";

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
  const dirty = () => text() !== saved();

  async function load(p: string) {
    setState("loading");
    try {
      const r = await api.readVersion(p);
      version = r.version;
      setText(r.text);
      setSaved(r.text);
      setState("ready");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBinary(e instanceof ApiError && (e.status === 415 || e.status === 413));
      setState("error");
    }
  }

  let area: HTMLTextAreaElement | undefined;

  async function save(asNew = false) {
    if (saving()) return;
    let p = path();
    if (!p || asNew) {
      const chosen = await pickSavePath({ name: p ? baseName(p) : "untitled.txt", directory: p ? dirName(p) : undefined });
      if (!chosen) return;
      p = chosen;
    }
    const content = text();
    // a path picked in the save dialog was already confirmed there
    let expect = p === path() ? version : "";
    setSaving(true);
    try {
      for (;;) {
        try {
          version = (await api.writeVersion(p, content, expect || undefined)).version;
          break;
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 412) || !(await confirmOverwrite(p, e.code, { saveAs: true }))) throw e;
          expect = "";
        }
      }
      setPath(p);
      setSaved(content);
      bumpFs();
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 412)) toastError(e);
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

  createEffect(
    () => props.win.props.path as string | undefined,
    (p) => {
      if (p) load(p);
      else setState("ready");
    }
  );

  // Per-window hooks: derived title + "unsaved changes" guard on close.
  createEffect(
    () => props.win.id,
    (id) => {
      const dropTitle = provideTitle(id, () => `${path() ? baseName(path()!) : "Untitled"}${dirty() ? " — Edited" : ""}`);
      setCloseGuard(id, () =>
        dirty()
          ? confirmAction(
              `Do you want to save the changes made to “${path() ? baseName(path()!) : "Untitled"}”?`,
              "Your changes will be lost if you don't save them.",
              "Don't Save",
              true
            )
          : true
      );
      return () => {
        dropTitle();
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
            label: "File",
            items: () => [
              { label: "New Text Document", action: () => launch("editor") },
              "separator",
              { label: "Open…", hint: "Ctrl O", action: openFile },
              "separator",
              { label: "Save", hint: "Ctrl S", disabled: !ready || saving() || (!dirty() && !!path()), action: () => save() },
              { label: "Save As…", disabled: !ready || saving(), action: () => save(true) },
              { label: "Show in Files", disabled: !path(), action: () => launch("files", { path: dirName(path()!) }) },
              "separator",
              { label: "Close Window", action: () => requestClose(id) },
            ],
          },
          {
            label: "Edit",
            items: () => [
              { label: "Undo", hint: "Ctrl Z", disabled: !ready, action: edit("undo") },
              { label: "Redo", hint: "Ctrl Shift Z", disabled: !ready, action: edit("redo") },
              "separator",
              { label: "Cut", hint: "Ctrl X", disabled: !ready, action: edit("cut") },
              { label: "Copy", hint: "Ctrl C", disabled: !ready, action: edit("copy") },
              {
                label: "Paste",
                hint: "Ctrl V",
                disabled: !ready,
                action: async () => {
                  area?.focus();
                  try {
                    document.execCommand("insertText", false, await navigator.clipboard.readText());
                  } catch {}
                },
              },
              { label: "Select All", hint: "Ctrl A", disabled: !ready, action: () => (area?.focus(), area?.select()) },
            ],
          },
          {
            label: "View",
            items: () => [{ label: "Wrap Long Lines", checked: wrap(), action: () => setWrap((w) => !w) }],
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
          {path() ? dirName(path()!) : "Not saved yet"}
        </span>
        <div class="editor-actions">
          <button class={["seg", { on: wrap() }]} onClick={() => setWrap((w) => !w)} title="Wrap long lines">
            Wrap
          </button>
          <button class="btn btn-small btn-primary" onClick={() => save()} disabled={state() !== "ready" || saving() || (!dirty() && !!path())}>
            {saving() ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
      <Show when={state() === "ready"}>
        <textarea ref={area} data-bwignore="true" data-1p-ignore="true" data-lpignore="true"
          class="editor-area"
          value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={onKeyDown}
          spellcheck={false}
          autocapitalize="off"
          autocomplete="off"
          wrap={wrap() ? "soft" : "off"}
        />
      </Show>
      <Show when={state() === "loading"}>
        <div class="placeholder">Loading…</div>
      </Show>
      <Show when={state() === "error"}>
        <div class="placeholder">
          <p>{binary() ? "This file can't be opened in Text Editor." : `Couldn't open the file: ${error()}`}</p>
          <Show when={binary() && path()}>
            <a class="btn btn-primary" href={api.downloadUrl(path()!)} download onClick={() => toast("Download started")}>
              <IconDownload /> Download
            </a>
          </Show>
        </div>
      </Show>
      <div class="statusbar">
        <span>{state() === "ready" ? `${lines()} lines · ${words()} words · ${text().length} characters` : ""}</span>
        <span>{saving() ? "Saving…" : dirty() ? "Edited" : path() ? "Saved" : ""}</span>
      </div>
    </div>
  );
}
