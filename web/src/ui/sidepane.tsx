// The pane on the right of a list, about the selected row.
import type { JSX } from "@solidjs/web";
import { untrack } from "solid-js";
import { keptWidth, Resizer } from "./resizer";

export function SidePane(props: { widthKey: string; class?: string; label: string; children: JSX.Element }) {
  const width = keptWidth(untrack(() => props.widthKey));
  return (
    <aside class={["ctr-pane", props.class ?? ""]} aria-label={props.label} style={width.style()}>
      <Resizer edge="left" width={width} min={320} rest={340} />
      {props.children}
    </aside>
  );
}
