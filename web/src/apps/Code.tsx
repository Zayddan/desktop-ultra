// Code: code-server (VS Code in the browser) for this session's user,
// served by the worker under /code/. Not bundled: when it is missing, the
// app offers to install it in the user's home (no root needed).
import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { api } from "../api";
import { errText } from "../ui/form";
import { CodeAppIcon, IconCopy, IconPrompt, IconRefresh } from "../ui/icons";
import { toast } from "../ui/overlays";
import { activeId, focusWindow, type WinState } from "../wm/store";
import { launch } from "./registry";
import { pickFile, pickFolder } from "../ui/filepicker";
import { useMenus } from "../wm/menus";
import { t } from "../i18n";

const INSTALL_USER = `curl -fsSL https://code-server.dev/install.sh | sh -s -- --method=standalone --prefix="$HOME/.local"`;
const INSTALL_SYSTEM = `curl -fsSL https://code-server.dev/install.sh | sh`;

type State = "checking" | "missing" | "starting" | "ready" | "error";

export default function Code(props: { win: WinState }) {
  const [state, setState] = createSignal<State>("checking");
  const [error, setError] = createSignal("");
  const [version, setVersion] = createSignal("");
  let frame: HTMLIFrameElement | undefined;

  // Dock: an empty window; "Open in Code" / "Open With Code": that folder or file
  const target = () => ({ folder: props.win.props.path as string | undefined, file: props.win.props.file as string | undefined });

  async function check(startIt = true) {
    try {
      const st = await api.codeStatus();
      setVersion(st.version ?? "");
      if (!st.installed) return setState("missing");
      if (!startIt) return;
      if (!st.running) setState("starting");
      await api.codeStart();
      setState("ready");
    } catch (e) {
      setError(errText(e));
      setState("error");
    }
  }

  onSettled(() => {
    check();
    // while missing, notice the end of an installation
    const t = setInterval(() => {
      if (state() === "missing") api.codeStatus().then((st) => void (st.installed && check()), () => {});
    }, 4000);
    // clicks inside the frame don't reach the window: bring it to front
    const onBlur = () =>
      setTimeout(() => {
        if (frame && document.activeElement === frame && activeId() !== props.win.id) focusWindow(props.win.id);
      });
    window.addEventListener("blur", onBlur);
    return () => {
      clearInterval(t);
      window.removeEventListener("blur", onBlur);
    };
  });

  // give the keyboard to the editor when its window comes to front
  createEffect(
    () => activeId() === props.win.id && state() === "ready",
    (on) => {
      if (on) queueMicrotask(() => frame?.contentWindow?.focus());
    }
  );

  useMenus(() => props.win, () => [
    {
      label: t("menus.file"),
      items: () => [
        { label: t("code.newWindow"), action: () => launch("code") },
        "separator",
        {
          label: t("code.openFolder"),
          action: async () => {
            const p = await pickFolder({ title: t("code.openFolderTitle") });
            if (p) launch("code", { path: p });
          },
        },
        {
          label: t("code.openFile"),
          action: async () => {
            const p = await pickFile({ title: t("code.openFileTitle") });
            if (p) launch("code", { file: p });
          },
        },
      ],
    },
    {
      label: t("menus.view"),
      items: () => [{ label: t("code.reload"), disabled: state() !== "ready", action: () => frame && (frame.src = frame.src) }],
    },
  ]);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(t("code.copied"));
    } catch {
      toast(t("code.copyFailed"), "error");
    }
  }

  return (
    <div class="code-app">
      <Show when={state() === "ready"}>
        <iframe ref={frame} class="app-frame code-frame" src={api.codeUrl(target())} title={t("apps.code.name")} allow="clipboard-read; clipboard-write" />
      </Show>
      <Show when={state() === "checking" || state() === "starting"}>
        <div class="placeholder code-wait">
          <div class="spinner code-spinner" />
          <span>{state() === "starting" ? t("code.starting") : t("code.looking")}</span>
          <Show when={state() === "starting"}>
            <small class="muted">{t("code.firstStart")}</small>
          </Show>
        </div>
      </Show>
      <Show when={state() === "error"}>
        <div class="placeholder code-wait">
          <span>{t("code.failed")}</span>
          <pre class="code-error">{error()}</pre>
          <button class="btn btn-primary" onClick={() => check()}>
            <IconRefresh size={14} /> {t("common.retry")}
          </button>
        </div>
      </Show>
      <Show when={state() === "missing"}>
        <div class="code-missing">
          <CodeAppIcon size={72} />
          <h2>{t("code.installTitle")}</h2>
          <p class="muted">
            {t("code.intro")}
          </p>
          <div class="code-cmd">
            <div class="code-cmd-head">
              <strong>{t("code.justYou")}</strong>
              <span class="muted">{t("code.justYouHint")}</span>
            </div>
            <pre>{INSTALL_USER}</pre>
            <div class="code-cmd-actions">
              <button class="btn btn-small" onClick={() => copy(INSTALL_USER)}>
                <IconCopy size={12} /> {t("edit.copy")}
              </button>
              <button class="btn btn-small btn-primary" onClick={() => launch("terminal", { run: INSTALL_USER })}>
                <IconPrompt size={13} /> {t("code.installTerminal")}
              </button>
            </div>
          </div>
          <div class="code-cmd">
            <div class="code-cmd-head">
              <strong>{t("code.everyone")}</strong>
              <span class="muted">{t("code.everyoneHint")}</span>
            </div>
            <pre>{INSTALL_SYSTEM}</pre>
            <div class="code-cmd-actions">
              <button class="btn btn-small" onClick={() => copy(INSTALL_SYSTEM)}>
                <IconCopy size={12} /> {t("edit.copy")}
              </button>
              <button class="btn btn-small" onClick={() => launch("terminal", { run: INSTALL_SYSTEM })}>
                <IconPrompt size={13} /> {t("code.installTerminal")}
              </button>
            </div>
          </div>
          <p class="muted code-note">
            {t("code.scriptNote")}
            <Show when={version()}>
              <span> ({version()})</span>
            </Show>
          </p>
        </div>
      </Show>
    </div>
  );
}
