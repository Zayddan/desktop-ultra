// History chart (Activity): x is time from `from` to `to`, a line breaks
// where the server wasn't running. One or two series: the first filled, the
// second dashed, so they never depend on color alone.
import { createMemo, createSignal, For, Show } from "solid-js";
import type { Point } from "./chart";

export interface Series {
  label: string;
  points: Point[];
}

export default function TimeChart(props: {
  from: number;
  to: number;
  /** bucket length (ms): points further apart than this are a gap */
  step: number;
  series: Series[];
  max: number;
  ticks: number[];
  format: (v: number) => string;
  time: Intl.DateTimeFormat;
  label: string;
}) {
  const [hover, setHover] = createSignal<number | null>(null);
  let box: HTMLDivElement | undefined;

  const PAD_TOP = 6;
  const x = (t: number) => ((t + props.step / 2 - props.from) / (props.to - props.from)) * 100;
  const y = (v: number) => 100 - PAD_TOP - (Math.min(Math.max(v, 0), props.max) / (props.max || 1)) * (100 - PAD_TOP);

  function segments(pts: Point[]) {
    const out: Point[][] = [];
    for (const p of pts) {
      const cur = out.at(-1);
      if (cur && p.t - cur[cur.length - 1].t <= props.step * 1.5) cur.push(p);
      else out.push([p]);
    }
    return out;
  }

  const paths = createMemo(() =>
    props.series.map((s) => {
      let line = "";
      let area = "";
      for (const seg of segments(s.points)) {
        // a lone point still shows as a short dash
        const pts = seg.length === 1 ? [{ t: seg[0].t - props.step / 3, v: seg[0].v }, { t: seg[0].t + props.step / 3, v: seg[0].v }] : seg;
        let l = "";
        pts.forEach((p, i) => (l += `${i ? "L" : "M"}${x(p.t).toFixed(2)},${y(p.v).toFixed(2)}`));
        line += l;
        area += `${l}L${x(pts[pts.length - 1].t).toFixed(2)},100L${x(pts[0].t).toFixed(2)},100Z`;
      }
      return { line, area };
    })
  );

  function move(e: PointerEvent) {
    const pts = props.series[0]?.points ?? [];
    if (!box || !pts.length) return;
    const r = box.getBoundingClientRect();
    const t = props.from + ((e.clientX - r.left) / r.width) * (props.to - props.from) - props.step / 2;
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i].t - t) < Math.abs(pts[best].t - t)) best = i;
    setHover(Math.abs(pts[best].t - t) <= props.step * 2 ? best : null);
  }

  const hovered = () => {
    const i = hover();
    const first = props.series[0]?.points;
    if (i === null || !first || i >= first.length) return null;
    const t = first[i].t;
    return {
      t,
      left: x(t),
      values: props.series.map((s) => ({ label: s.label, v: s.points.find((p) => p.t === t)?.v })),
      top: y(first[i].v),
    };
  };

  return (
    <div class="chart" ref={box} onPointerMove={move} onPointerLeave={() => setHover(null)} role="img" aria-label={props.label}>
      <For each={props.ticks}>
        {(t) => (
          <div class="chart-grid" style={{ top: `${y(t)}%` }}>
            <span>{props.format(t)}</span>
          </div>
        )}
      </For>
      <svg class="chart-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <For each={paths()} keyed={false}>
          {(p, i) => (
            <>
              <Show when={i === 0}>
                <path class="chart-area" d={p().area} />
              </Show>
              <path class={["chart-line", { second: i > 0 }]} d={p().line} vector-effect="non-scaling-stroke" />
            </>
          )}
        </For>
      </svg>
      <Show when={hovered()}>
        {(h) => (
          <>
            <div class="chart-cross" style={{ left: `${h().left}%` }} />
            <div class="chart-dot" style={{ left: `${h().left}%`, top: `${h().top}%` }} />
            <div class={["chart-tip", { flip: h().left > 70 }]} style={{ left: `${h().left}%` }}>
              <For each={h().values}>
                {(s) => (
                  <Show when={h().values.length > 1} fallback={<strong>{s.v === undefined ? "–" : props.format(s.v!)}</strong>}>
                    <span class="chart-tip-row">
                      {s.label} <strong>{s.v === undefined ? "–" : props.format(s.v!)}</strong>
                    </span>
                  </Show>
                )}
              </For>
              <span>{props.time.format(h().t)}</span>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}

/** a round axis maximum just above v: 1, 2 or 5 times a power of ten */
export function niceMax(v: number) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v * 1.1));
  for (const m of [1, 2, 5, 10]) if (m * p >= v * 1.1) return m * p;
  return 10 * p;
}
