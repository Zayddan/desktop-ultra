// A color picker in the desktop's style: saturation and brightness on a
// square, the hue on a bar, the hex code, and the browser's eyedropper when
// it has one.
import { createSignal, onSettled, Show, untrack } from "solid-js";
import { t } from "../i18n";

interface Hsv {
  h: number; // 0-360
  s: number; // 0-1
  v: number; // 0-1
}

export function hexToHsv(hex: string): Hsv {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return "#" + [f(5), f(3), f(1)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

const HEX = /^#?([0-9a-f]{6})$/i;

interface EyeDropperCtor {
  new (): { open(): Promise<{ sRGBHex: string }> };
}

export function ColorPicker(props: { value: string; onChange: (hex: string) => void; onClose: () => void }) {
  // the picker keeps its own hue: a gray has none, and dragging through one
  // mustn't lose it
  const start = untrack(() => props.value);
  const [hsv, setHsv] = createSignal<Hsv>(hexToHsv(start));
  const [text, setText] = createSignal(start);
  let panel: HTMLDivElement | undefined;

  function set(next: Hsv) {
    setHsv(next);
    const hex = hsvToHex(next);
    setText(hex);
    props.onChange(hex);
  }

  function drag(e: PointerEvent, move: (x: number, y: number) => void) {
    const el = e.currentTarget as HTMLElement;
    const at = (ev: PointerEvent) => {
      const r = el.getBoundingClientRect();
      move(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)));
    };
    el.setPointerCapture(e.pointerId);
    at(e);
    const onMove = (ev: PointerEvent) => at(ev);
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
  }

  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const onSquare = (e: PointerEvent) => {
    const { h } = hsv();
    drag(e, (x, y) => set({ h, s: x, v: 1 - y }));
  };
  const onHue = (e: PointerEvent) => {
    const { s, v } = hsv();
    drag(e, (x) => set({ h: Math.min(359.9, x * 360), s, v }));
  };

  function typed(v: string) {
    setText(v);
    const m = HEX.exec(v.trim());
    if (m) {
      const hex = "#" + m[1].toLowerCase();
      setHsv(hexToHsv(hex));
      props.onChange(hex);
    }
  }

  const dropper = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;
  async function pick() {
    if (!dropper) return;
    try {
      const { sRGBHex } = await new dropper().open();
      set(hexToHsv(sRGBHex.toLowerCase()));
    } catch {
      // cancelled
    }
  }

  onSettled(() => {
    const outside = (e: PointerEvent) => {
      if (panel && !panel.contains(e.target as Node) && !(e.target as Element).closest?.("[data-color-picker-toggle]")) props.onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", key);
    };
  });

  const hueColor = () => `hsl(${hsv().h} 100% 50%)`;

  return (
    <div class="color-picker" ref={panel} role="dialog" aria-label={t("colorpicker.choose")}>
      <div
        class="cp-square"
        role="slider"
        tabindex="0"
        aria-label={t("colorpicker.shade")}
        aria-valuenow={Math.round(hsv().s * 100)}
        aria-valuetext={hsvToHex(hsv())}
        onKeyDown={(e) => {
          const d = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, 0.02], ArrowDown: [0, -0.02] }[e.key];
          if (!d) return;
          e.preventDefault();
          const { h, s, v } = hsv();
          set({ h, s: clamp(s + d[0]), v: clamp(v + d[1]) });
        }}
        style={{ "background-color": hueColor() }} onPointerDown={onSquare}>
        <span
          class="cp-thumb"
          style={{ left: `${hsv().s * 100}%`, top: `${(1 - hsv().v) * 100}%`, background: hsvToHex(hsv()) }}
        />
      </div>
      <div
        class="cp-hue"
        role="slider"
        tabindex="0"
        aria-label={t("colorpicker.hue")}
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv().h)}
        onKeyDown={(e) => {
          const d = { ArrowLeft: -4, ArrowRight: 4 }[e.key];
          if (!d) return;
          e.preventDefault();
          const { h, s, v } = hsv();
          set({ h: Math.min(359.9, Math.max(0, h + d)), s, v });
        }}
        onPointerDown={onHue}>
        <span class="cp-thumb" style={{ left: `${(hsv().h / 360) * 100}%`, background: hueColor() }} />
      </div>
      <div class="cp-foot">
        <span class="cp-preview" style={{ background: hsvToHex(hsv()) }} />
        <input
          class="input mono cp-hex"
          value={text()}
          spellcheck={false}
          maxlength={7}
          aria-label={t("colorpicker.hex")}
          onInput={(e) => typed(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") props.onClose();
          }}
        />
        <Show when={dropper}>
          <button class="btn btn-small cp-dropper" title={t("colorpicker.eyedropper")} onClick={pick}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M14.5 5.5l4 4M17 3l4 4-3 3-4-4zM14 6l-9.3 9.3a2 2 0 0 0-.5 1L3 21l4.7-1.2a2 2 0 0 0 1-.5L18 10" />
            </svg>
          </button>
        </Show>
      </div>
    </div>
  );
}
