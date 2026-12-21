// Live single-series area chart (Activity): one y-axis with a fixed scale,
// newest sample on the right, crosshair + tooltip on hover.
import { createMemo, createSignal, For, Show } from "solid-js";
import { locale } from "../i18n";

export interface Point {
  t: number; // ms
  v: number;
}

const timeFmt = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

export default function AreaChart(props: {
  points: Point[];
  /** number of sample slots across the width (fixed x-scale) */
  capacity: number;
  max: number;
  format: (v: number) => string;
  /** gridline values, labelled on the right */
  ticks: number[];
  label: string;
}) {
  const [hover, setHover] = createSignal<number | null>(null);
  let box: HTMLDivElement | undefined;

  const PAD_TOP = 6;
  const x = (i: number, n: number) => ((props.capacity - n + i) / (props.capacity - 1)) * 100;
  const y = (v: number) => 100 - PAD_TOP - (Math.min(Math.max(v, 0), props.max) / props.max) * (100 - PAD_TOP);

  const paths = createMemo(() => {
    const pts = props.points;
    const n = pts.length;
    if (n < 2) return { line: "", area: "" };
    let line = "";
    pts.forEach((p, i) => (line += `${i ? "L" : "M"}${x(i, n).toFixed(2)},${y(p.v).toFixed(2)}`));
    const area = `${line}L${x(n - 1, n).toFixed(2)},100L${x(0, n).toFixed(2)},100Z`;
    return { line, area };
  });

  function move(e: PointerEvent) {
    const n = props.points.length;
    if (!box || n === 0) return;
    const r = box.getBoundingClientRect();
    const slot = Math.round(((e.clientX - r.left) / r.width) * (props.capacity - 1));
    const i = slot - (props.capacity - n);
    setHover(i < 0 ? null : Math.min(i, n - 1));
  }

  const hovered = () => {
    const i = hover();
    const pts = props.points;
    if (i === null || i >= pts.length) return null;
    return { p: pts[i], left: x(i, pts.length), top: y(pts[i].v) };
  };

  const last = () => props.points[props.points.length - 1];

  return (
    <div
      class="chart"
      ref={box}
      onPointerMove={move}
      onPointerLeave={() => setHover(null)}
      role="img"
      aria-label={`${props.label}: ${last() ? props.format(last()!.v) : "no data"}`}
    >
      <For each={props.ticks}>
        {(t) => (
          <div class="chart-grid" style={{ top: `${y(t)}%` }}>
            <span>{props.format(t)}</span>
          </div>
        )}
      </For>
      <svg class="chart-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path class="chart-area" d={paths().area} />
        <path class="chart-line" d={paths().line} vector-effect="non-scaling-stroke" />
      </svg>
      <Show when={hovered()}>
        {(h) => (
          <>
            <div class="chart-cross" style={{ left: `${h().left}%` }} />
            <div class="chart-dot" style={{ left: `${h().left}%`, top: `${h().top}%` }} />
            <div class={["chart-tip", { flip: h().left > 70 }]} style={{ left: `${h().left}%` }}>
              <strong>{props.format(h().p.v)}</strong>
              <span>{timeFmt.format(h().p.t)}</span>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}
