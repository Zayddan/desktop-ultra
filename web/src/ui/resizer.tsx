// The edge of a sidebar or a side pane, to change its width: drag it, or use
// the arrows; a double click or Home goes back to the usual width.
import { createSignal } from "solid-js";
import { t } from "../i18n";

/** a width kept in this browser; undefined: the one of the style sheet */
export function keptWidth(key: string) {
  const [width, setWidth] = createSignal(Number(localStorage.getItem(key)) || 0);
  return {
    style: () => (width() ? { width: `${width()}px` } : undefined),
    set: (w: number) => {
      setWidth(w);
      if (w) localStorage.setItem(key, String(w));
      else localStorage.removeItem(key);
    },
  };
}

/** Goes inside the part it resizes, on its left or right edge. */
export function Resizer(props: { edge: "left" | "right"; width: ReturnType<typeof keptWidth>; min: number; max?: number; /** what stays for the rest */ rest: number }) {
  let handle: HTMLDivElement | undefined;
  const part = () => handle!.parentElement!;
  const resize = (w: number) => {
    const most = Math.min(props.max ?? Infinity, part().parentElement!.clientWidth - props.rest);
    props.width.set(Math.round(Math.max(props.min, Math.min(w, most))));
  };
  const drag = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const box = part().getBoundingClientRect();
    handle!.setPointerCapture(e.pointerId);
    const from = e.clientX;
    const move = (ev: PointerEvent) => resize(box.width + (ev.clientX - from) * (props.edge === "right" ? 1 : -1));
    const up = () => {
      handle!.removeEventListener("pointermove", move);
      handle!.removeEventListener("lostpointercapture", up);
    };
    handle!.addEventListener("pointermove", move);
    handle!.addEventListener("lostpointercapture", up);
    e.preventDefault();
  };
  const key = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
    if (step) resize(part().getBoundingClientRect().width + step * (props.edge === "right" ? 1 : -1));
    else if (e.key === "Home") props.width.set(0);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div
      ref={handle}
      class={["resizer", props.edge]}
      role="separator"
      aria-orientation="vertical"
      aria-label={t("common.resize")}
      tabindex="0"
      data-no-drag
      onPointerDown={drag}
      onKeyDown={key}
      onDblClick={(e) => {
        e.stopPropagation();
        props.width.set(0);
      }}
    />
  );
}
