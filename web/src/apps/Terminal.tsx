import { createEffect, createSignal, For, Show, untrack } from "solid-js";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { api } from "../api";
import { accentHex, setUiPref, uiPrefs } from "../state";
import { activeId, closeWindow, onWindowClose, requestClose, setWindowProps, setWindowTitle, type WinState } from "../wm/store";
import { newKey } from "../wm/session";
import { provideMenus } from "../wm/menus";
import { launch } from "./registry";
import { touchScreen } from "../phone";
import { t } from "../i18n";
import { IconArrowDown, IconArrowLeft, IconArrowRight, IconArrowUp } from "../ui/icons";
import { isMac, keys } from "../ui/keys";
import { liveTyping } from "../ui/livetyping";

// keep in step with --term-bg in styles.css
const BG = "#14131a";

function theme(accent: string): ITheme {
  return {
    background: BG,
    foreground: "#e2e1ea",
    cursor: accent,
    cursorAccent: BG,
    selectionBackground: accent + "59",
    selectionInactiveBackground: accent + "2e",
    scrollbarSliderBackground: "#ffffff1f",
    scrollbarSliderHoverBackground: "#ffffff33",
    scrollbarSliderActiveBackground: "#ffffff47",
    black: "#2b2935", red: "#ff6b7d", green: "#7ddb9c", yellow: "#f2c66d",
    blue: "#7ca6ff", magenta: "#c49bff", cyan: "#6ad4e4", white: "#d4d3de",
    brightBlack: "#6d6a80", brightRed: "#ff929f", brightGreen: "#a3ebbb", brightYellow: "#f7d898",
    brightBlue: "#a4c1ff", brightMagenta: "#dabeff", brightCyan: "#97e3ee", brightWhite: "#ffffff",
  };
}

const accentColor = () => accentHex();

const FONT = '"JetBrains Mono Variable"';
const FALLBACK = '"Cascadia Code", Menlo, Consolas, "DejaVu Sans Mono", monospace';
const fontSize = () => Math.max(9, Math.min(28, uiPrefs.termFontSize || 13));


/** keys a phone's keyboard lacks: what they send, the arrows' last letter */
const KEYS: { label?: string; icon?: typeof IconArrowLeft; name: string; send?: string; arrow?: string }[] = [
  { label: "esc", name: "Esc", send: "\x1b" },
  { label: "tab", name: "Tab", send: "\t" },
  { label: "ctrl", name: "Ctrl" },
  { icon: IconArrowLeft, name: "Left", arrow: "D" },
  { icon: IconArrowDown, name: "Down", arrow: "B" },
  { icon: IconArrowUp, name: "Up", arrow: "A" },
  { icon: IconArrowRight, name: "Right", arrow: "C" },
  { label: "/", name: "/", send: "/" },
  { label: "-", name: "-", send: "-" },
  { label: "|", name: "|", send: "|" },
  { label: "~", name: "~", send: "~" },
];

function copySelection(term: XTerm) {
  const text = term.getSelection();
  if (text) navigator.clipboard.writeText(text).catch(() => {});
  term.clearSelection();
}

export default function Terminal(props: { win: WinState }) {
  let host: HTMLDivElement | undefined;
  let term: XTerm | undefined;
  let fitNow: (() => void) | undefined;
  let typing: ReturnType<typeof liveTyping> | undefined;
  // Ctrl pressed on the row of keys: it goes with the next key typed
  const [ctrl, setCtrl] = createSignal(false);
  let ctrlNext = false;
  const holdCtrl = (on: boolean) => {
    ctrlNext = on;
    setCtrl(on);
  };
  const pressKey = (k: (typeof KEYS)[number]) => {
    if (!term) return;
    typing?.moved();
    if (k.arrow) {
      const mod = ctrlNext;
      holdCtrl(false);
      term.input(mod ? `\x1b[1;5${k.arrow}` : `\x1b${term.modes.applicationCursorKeysMode ? "O" : "["}${k.arrow}`);
    } else if (k.send) term.input(k.send);
    else holdCtrl(!ctrlNext);
  };

  // Build the terminal once per window; the cleanup tears everything down.
  // The shell is named by a key kept in the window's props: after a reload
  // the same key reconnects to it (see internal/worker/term.go).
  createEffect(
    () => props.win.id,
    (id) => {
    const { cwd, run, container } = untrack(() => props.win.props as { cwd?: string; run?: string; container?: string });
    let key = untrack(() => props.win.props.term as string | undefined);
    if (!key) {
      key = newKey();
      setWindowProps(id, { term: key });
    }
    // later changes come through the effect below
    const size = untrack(fontSize);
    const xt = new XTerm({
      theme: theme(untrack(accentColor)),
      fontFamily: FALLBACK,
      fontSize: size,
      lineHeight: 1.25,
      cursorBlink: true,
      cursorInactiveStyle: "outline",
      scrollback: 10000,
      allowProposedApi: true,
    });
    term = xt;
    const fit = new FitAddon();
    xt.loadAddon(fit);
    xt.loadAddon(new WebLinksAddon());
    xt.open(host!);
    for (const [k, v] of [["data-bwignore", "true"], ["data-1p-ignore", "true"], ["data-lpignore", "true"]]) xt.textarea?.setAttribute(k, v);
    try {
      const gl = new WebglAddon();
      gl.onContextLoss(() => gl.dispose());
      xt.loadAddon(gl);
    } catch {
      // no WebGL: xterm draws with the DOM
    }
    // whole cells only: what's left over is shared on both sides, so the text
    // sits in the middle of the window
    const fitCentered = () => {
      const el = xt.element;
      const screen = el?.querySelector(".xterm-screen");
      if (!el || !screen || !host) return;
      el.style.padding = "0";
      fit.fit();
      const h = host.getBoundingClientRect();
      const sc = screen.getBoundingClientRect();
      el.style.padding = `${Math.floor((h.bottom - sc.bottom) / 2)}px 0 0 ${Math.floor((h.right - sc.right) / 2)}px`;
    };
    fitCentered();
    fitNow = fitCentered;
    // measured again once the bundled font is there, or the cells are too wide
    document.fonts.load(`${size}px ${FONT}`).then(
      () => {
        if (term !== xt) return;
        xt.options.fontFamily = `${FONT}, ${FALLBACK}`;
        fitCentered();
      },
      () => {}
    );

    // Ctrl+C still interrupts without a selection; pasting is left to the
    // browser's paste event, which needs no clipboard permission
    xt.attachCustomKeyEventHandler((ev) => {
      // text size, instead of the browser's zoom
      if (ev.type === "keydown" && (isMac ? ev.metaKey : ev.ctrlKey) && !ev.altKey && ["=", "+", "-", "0"].includes(ev.key)) {
        ev.preventDefault();
        setUiPref("termFontSize", ev.key === "0" ? 13 : Math.max(9, Math.min(28, fontSize() + (ev.key === "-" ? -1 : 1))));
        return false;
      }
      if (isMac || ev.type !== "keydown" || !ev.ctrlKey || ev.altKey || ev.metaKey) return true;
      const k = ev.key.toLowerCase();
      if (k === "c" && (ev.shiftKey || xt.hasSelection())) {
        ev.preventDefault();
        copySelection(xt);
        return false;
      }
      return k !== "v";
    });

    let ws: WebSocket | undefined;
    let ended = false;
    let retry = 0;
    let retryTimer = 0;
    let replaying = false;
    const enc = new TextEncoder();
    const endWith = (text: string) => {
      ended = true;
      xt.write(`\r\n\x1b[2m— ${text} —\x1b[0m\r\n`);
    };

    const connect = (first: boolean) => {
      const sock = new WebSocket(api.terminalUrl({ cols: xt.cols, rows: xt.rows, cwd: (untrack(() => props.win.props.cwd) as string | undefined) ?? cwd, key, container }));
      ws = sock;
      sock.binaryType = "arraybuffer";
      let replay = false;
      sock.onopen = () => {
        retry = 0;
        // the server sends the shell's recent output again
        xt.reset();
        // a command to run (e.g. an installer), typed as if by the user
        if (first && run) sock.send(enc.encode(run + "\r"));
      };
      sock.onmessage = (e) => {
        if (typeof e.data === "string") {
          const msg = JSON.parse(e.data) as { type: string; dir?: string };
          if (msg.type === "dir" && msg.dir) setWindowProps(id, { cwd: msg.dir });
          if (msg.type === "replay") replay = true;
          return;
        }
        const data = new Uint8Array(e.data);
        if (!replay) return xt.write(data);
        replay = false;
        replaying = true;
        xt.write(data, () => (replaying = false));
      };
      sock.onclose = (e) => {
        if (ended || ws !== sock) return;
        if (e.reason === "exit") return endWith(t("terminal.ended"));
        if (e.reason === "elsewhere") return endWith(t("terminal.elsewhere"));
        // the connection dropped (sleep, network): the shell is still there
        retryTimer = window.setTimeout(() => connect(false), Math.min(1000 * 2 ** retry++, 15000));
      };
    };
    connect(true);

    const send = (data: string | Uint8Array<ArrayBuffer>) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(data);
    };
    xt.onData((d) => {
      if (ended) return closeWindow(id);
      // answers to questions programs asked before the reload, asked again by the replay
      if (replaying && /^\x1b[[\]P]/.test(d)) return;
      if (ctrlNext && d.length === 1) {
        holdCtrl(false);
        if (/[@-_a-z ]/.test(d)) d = String.fromCharCode(d.toUpperCase().charCodeAt(0) & 0x1f);
      }
      send(enc.encode(d));
    });
    xt.onBinary((d) => send(Uint8Array.from(d, (c) => c.charCodeAt(0))));
    xt.onResize(({ cols, rows }) => send(JSON.stringify({ type: "resize", cols, rows })));
    xt.onTitleChange((title) => setWindowTitle(id, title || t("apps.terminal.name")));

    // xterm doesn't scroll with a finger; full-screen programs (less, vim)
    // have no scrollback and get the arrows, as they do from a wheel
    let touchY: number | null = null;
    const onTouch = (e: TouchEvent) => {
      const y = e.touches.length === 1 ? e.touches[0].clientY : null;
      if (e.type !== "touchmove" || y === null || touchY === null) {
        touchY = y;
        return;
      }
      e.preventDefault();
      const line = (host?.clientHeight ?? 0) / xt.rows || 16;
      const lines = Math.trunc((touchY - y) / line);
      if (!lines) return;
      touchY -= lines * line;
      if (xt.buffer.active.type === "normal") xt.scrollLines(lines);
      else {
        const arrow = `\x1b${xt.modes.applicationCursorKeysMode ? "O" : "["}${lines > 0 ? "B" : "A"}`;
        send(enc.encode(arrow.repeat(Math.abs(lines))));
      }
    };
    const inner = host!;
    for (const type of ["touchstart", "touchmove", "touchend"] as const) inner.addEventListener(type, onTouch, { passive: false });

    if (/Android/.test(navigator.userAgent)) typing = liveTyping(inner, (d) => xt.input(d));

    const ro = new ResizeObserver(() => {
      if (host && host.offsetWidth > 0 && host.offsetHeight > 0) fitCentered();
    });
    ro.observe(host!);
    xt.focus();

    const dropClose = onWindowClose(id, () => send(JSON.stringify({ type: "close" })));

    return () => {
      ended = true;
      dropClose();
      clearTimeout(retryTimer);
      ro.disconnect();
      typing?.stop();
      for (const type of ["touchstart", "touchmove", "touchend"] as const) inner.removeEventListener(type, onTouch);
      ws?.close();
      xt.dispose();
      term = undefined;
    };
    }
  );

  const setFontSize = (n: number) => setUiPref("termFontSize", Math.max(9, Math.min(28, n)));

  // the text size and accent apply to every open terminal at once
  createEffect(
    () => ({ size: fontSize(), accent: accentColor() }),
    ({ size, accent }) => {
      if (!term) return;
      term.options.theme = theme(accent);
      if (term.options.fontSize !== size) {
        term.options.fontSize = size;
        requestAnimationFrame(() => fitNow?.());
      }
    }
  );

  createEffect(
    () => props.win.id,
    (id) =>
      provideMenus(id, () => [
        {
          label: t("terminal.shell"),
          items: () => [
            { label: t("menubar.newTerminal"), action: () => launch("terminal") },
            "separator",
            { label: t("menubar.closeWindow"), action: () => requestClose(id) },
          ],
        },
        {
          label: t("menus.edit"),
          items: () => [
            {
              label: t("edit.copy"),
              hint: keys("Ctrl C"),
              disabled: !term?.hasSelection(),
              action: () => {
                if (term) copySelection(term);
                term?.focus();
              },
            },
            {
              label: t("edit.paste"),
              hint: keys("Ctrl V"),
              action: async () => {
                try {
                  term?.paste(await navigator.clipboard.readText());
                } catch {}
                term?.focus();
              },
            },
            { label: t("edit.selectAll"), action: () => term?.selectAll() },
            "separator",
            { label: t("terminal.clear"), action: () => (term?.clear(), term?.focus()) },
          ],
        },
        {
          label: t("menus.view"),
          items: () => [
            { label: t("terminal.bigger"), hint: keys("Ctrl +"), action: () => setFontSize(fontSize() + 1) },
            { label: t("terminal.smaller"), hint: keys("Ctrl -"), action: () => setFontSize(fontSize() - 1) },
            { label: t("terminal.actual"), hint: keys("Ctrl 0"), action: () => setFontSize(13) },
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

  // fit measures the terminal's parent, padding included: the padding goes on
  // an outer box
  return (
    <div class="terminal-host">
      <div class="terminal-inner" ref={host} />
      <Show when={touchScreen}>
        {/* the pointer goes down without taking the focus: the keyboard stays */}
        <div class="term-keys" role="toolbar" aria-label={t("phone.keys")} onMouseDown={(e) => e.preventDefault()}>
          <For each={KEYS}>
            {(k) => (
              <button class={{ on: !k.send && !k.arrow && ctrl() }} aria-pressed={!k.send && !k.arrow && ctrl() ? "true" : "false"} aria-label={k.name} onClick={() => pressKey(k)}>
                {k.icon ? <k.icon size={16} /> : k.label}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
