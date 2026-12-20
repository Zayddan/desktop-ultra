// An app's window: its interface in a sandboxed frame (opaque origin, no
// cookie, no access to the desktop), talking to the desktop through the
// bridge in appbridge.ts.
import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { api } from "../api";
import { installedApps, isAppEnabled } from "../installed";
import { darkMode } from "../state";
import { errText } from "../ui/form";
import { activeId, focusWindow, type WinState } from "../wm/store";
import { connectFrame, postToFrame } from "./appbridge";

export default function AppHost(props: { win: WinState }) {
  const id = props.win.props.appId as string;
  const info = () => installedApps().find((p) => p.id === id);
  const [base, setBase] = createSignal("");
  const [error, setError] = createSignal("");
  let frame: HTMLIFrameElement | undefined;

  onSettled(() => {
    if (!info()) {
      setError("This app is not installed any more.");
      return;
    }
    const rv = info()!.revoked;
    if (rv) {
      setError(`${info()!.name} was withdrawn from the app catalog${rv.reason ? `: ${rv.reason}` : ""}. Uninstall it from the Apps app.`);
      return;
    }
    if (!isAppEnabled(id)) {
      setError("This app is hidden. Show it again from the Apps app.");
      return;
    }
    api.appFrame(id).then(
      (r) => setBase(r.base),
      (e) => setError(errText(e))
    );
    const off = connectFrame(() => frame, { id, win: { id: props.win.id, file: () => props.win.props.file as string | undefined } });
    // clicks inside the frame don't reach the window: bring it to front
    const onBlur = () =>
      setTimeout(() => {
        if (frame && document.activeElement === frame && activeId() !== props.win.id) focusWindow(props.win.id);
      });
    window.addEventListener("blur", onBlur);
    return () => {
      off();
      window.removeEventListener("blur", onBlur);
    };
  });

  createEffect(
    () => darkMode(),
    (dark) => postToFrame(frame, { du: 1, event: "theme", data: { dark } })
  );

  const src = () => {
    const entry = info()?.app?.entry ?? "index.html";
    return base() + entry.split("/").map(encodeURIComponent).join("/");
  };

  return (
    <div class="app-host">
      <Show when={!error()} fallback={<div class="placeholder">{error()}</div>}>
        <Show when={base()}>
          <iframe
            ref={frame}
            class="app-frame installed-frame"
            src={src()}
            title={info()?.name ?? "App"}
            sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"
            allow="clipboard-write"
          />
        </Show>
      </Show>
    </div>
  );
}
