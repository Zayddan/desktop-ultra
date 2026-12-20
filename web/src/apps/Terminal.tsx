import { createEffect } from "solid-js";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { api } from "../api";
import { activeId, closeWindow, requestClose, setWindowTitle, type WinState } from "../wm/store";
import { provideMenus } from "../wm/menus";
import { launch } from "./registry";

const theme = {
  background: "#0b0e17",
  foreground: "#d7dcef",
  cursor: "#7c9cff",
  cursorAccent: "#0b0e17",
  selectionBackground: "#7c9cff55",
  black: "#1b1f2e", red: "#ff6b81", green: "#5ee6a0", yellow: "#ffd166",
  blue: "#7c9cff", magenta: "#c792ea", cyan: "#5ad7e6", white: "#d7dcef",
  brightBlack: "#5b6178", brightRed: "#ff8fa0", brightGreen: "#86f0bd", brightYellow: "#ffe08f",
  brightBlue: "#a3b9ff", brightMagenta: "#dcb2f5", brightCyan: "#8be7f0", brightWhite: "#ffffff",
};

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

function copySelection(t: XTerm) {
  const text = t.getSelection();
  if (text) navigator.clipboard.writeText(text).catch(() => {});
  t.clearSelection();
}

export default function Terminal(props: { win: WinState }) {
  let host: HTMLDivElement | undefined;
  let term: XTerm | undefined;
  let fitNow: (() => void) | undefined;

  // Build the terminal once per (window, start directory): an effect over
  // those reads, whose cleanup tears everything down.
  createEffect(
    () => ({ id: props.win.id, cwd: props.win.props.cwd as string | undefined, run: props.win.props.run as string | undefined }),
    ({ id, cwd, run }) => {
    const t = new XTerm({
      theme,
      fontFamily: '"JetBrains Mono", "Cascadia Code", "Fira Code", Menlo, Consolas, monospace',
      fontSize: 14,
      cursorBlink: true,
      scrollback: 10000,
      allowProposedApi: true,
    });
    term = t;
    const fit = new FitAddon();
    t.loadAddon(fit);
    t.loadAddon(new WebLinksAddon());
    t.open(host!);
    for (const [k, v] of [["data-bwignore", "true"], ["data-1p-ignore", "true"], ["data-lpignore", "true"]]) t.textarea?.setAttribute(k, v);
    fit.fit();
    fitNow = () => fit.fit();

    // Cmd+C and Cmd+V already work on a Mac. Elsewhere Ctrl+C must stay the
    // interrupt, so it copies only when text is selected, like Windows
    // Terminal; Ctrl+V and Ctrl+Shift+V are left to the browser, whose paste
    // event the terminal handles without asking for clipboard access.
    t.attachCustomKeyEventHandler((ev) => {
      if (isMac || ev.type !== "keydown" || !ev.ctrlKey || ev.altKey || ev.metaKey) return true;
      const k = ev.key.toLowerCase();
      if (k === "c" && (ev.shiftKey || t.hasSelection())) {
        ev.preventDefault();
        copySelection(t);
        return false;
      }
      return k !== "v";
    });

    const ws = new WebSocket(api.terminalUrl({ cols: t.cols, rows: t.rows, cwd }));
    ws.binaryType = "arraybuffer";
    let ended = false;
    const enc = new TextEncoder();

    // a command to run (e.g. an installer), typed as if by the user
    if (run) ws.onopen = () => ws.send(enc.encode(run + "\r"));
    ws.onmessage = (e) => t.write(typeof e.data === "string" ? e.data : new Uint8Array(e.data));
    ws.onclose = () => {
      if (ended) return;
      ended = true;
      t.write("\r\n\x1b[90m[Process completed — press any key to close]\x1b[0m\r\n");
    };
    const send = (data: string | Uint8Array<ArrayBuffer>) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    };
    t.onData((d) => (ended ? closeWindow(id) : send(enc.encode(d))));
    t.onBinary((d) => send(Uint8Array.from(d, (c) => c.charCodeAt(0))));
    t.onResize(({ cols, rows }) => send(JSON.stringify({ type: "resize", cols, rows })));
    t.onTitleChange((title) => setWindowTitle(id, title || "Terminal"));

    const ro = new ResizeObserver(() => {
      if (host && host.offsetWidth > 0 && host.offsetHeight > 0) fit.fit();
    });
    ro.observe(host!);
    t.focus();

    return () => {
      ended = true;
      ro.disconnect();
      ws.close();
      t.dispose();
      term = undefined;
    };
    }
  );

  const setFontSize = (n: number) => {
    if (!term) return;
    term.options.fontSize = Math.max(9, Math.min(28, n));
    requestAnimationFrame(() => fitNow?.());
  };

  createEffect(
    () => props.win.id,
    (id) =>
      provideMenus(id, () => [
        {
          label: "Shell",
          items: () => [
            { label: "New Terminal Window", action: () => launch("terminal") },
            "separator",
            { label: "Close Window", action: () => requestClose(id) },
          ],
        },
        {
          label: "Edit",
          items: () => [
            {
              label: "Copy",
              hint: isMac ? "⌘C" : "Ctrl C",
              disabled: !term?.hasSelection(),
              action: () => {
                if (term) copySelection(term);
                term?.focus();
              },
            },
            {
              label: "Paste",
              hint: isMac ? "⌘V" : "Ctrl V",
              action: async () => {
                try {
                  term?.paste(await navigator.clipboard.readText());
                } catch {}
                term?.focus();
              },
            },
            { label: "Select All", action: () => term?.selectAll() },
            "separator",
            { label: "Clear Scrollback", action: () => (term?.clear(), term?.focus()) },
          ],
        },
        {
          label: "View",
          items: () => [
            { label: "Bigger", action: () => setFontSize((term?.options.fontSize ?? 14) + 1) },
            { label: "Smaller", action: () => setFontSize((term?.options.fontSize ?? 14) - 1) },
            { label: "Actual Size", action: () => setFontSize(14) },
          ],
        },
      ])
  );

  // Give the keyboard to the terminal whenever its window comes to front.
  createEffect(
    () => activeId() === props.win.id,
    (active) => {
      if (active) term?.focus();
    }
  );

  return <div class="terminal-host" ref={host} />;
}
