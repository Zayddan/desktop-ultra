// The pane on the right of a list, about the selected row. Its edge can be
// dragged, a double click on it goes back to the usual width.
import { createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";

export function SidePane(props: { widthKey: string; class?: string; label: string; children: JSX.Element }) {
  const [width, setWidth] = createSignal(Number(localStorage.getItem(props.widthKey)) || 0);
  const resize = (e: PointerEvent) => {
    const handle = e.currentTarget as HTMLElement;
    const split = handle.parentElement!.parentElement!.getBoundingClientRect();
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setWidth(Math.round(Math.min(Math.max(split.right - ev.clientX, 320), split.width - 340)));
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      localStorage.setItem(props.widthKey, String(width()));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    e.preventDefault();
  };
  return (
    <aside class={["ctr-pane", props.class ?? ""]} aria-label={props.label} style={width() ? { width: `${width()}px` } : undefined}>
      <div class="ctr-pane-resize" onPointerDown={resize} onDblClick={() => (setWidth(0), localStorage.removeItem(props.widthKey))} />
      {props.children}
    </aside>
  );
}
