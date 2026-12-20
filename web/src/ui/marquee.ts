// Rubber-band selection: drag on empty space to select the items it touches.
// Items are found by their data-key attribute inside the container.

export function startMarquee(
  e: PointerEvent,
  container: HTMLElement,
  onChange: (keys: Set<string>) => void,
  opts: { additive?: Set<string> } = {}
) {
  if (e.button !== 0) return;
  const origin = { x: e.clientX, y: e.clientY };
  const box = document.createElement("div");
  box.className = "marquee";
  document.body.appendChild(box);
  let moved = false;

  const items = [...container.querySelectorAll<HTMLElement>("[data-key]")].map((el) => ({
    key: el.dataset.key!,
    el,
  }));

  const move = (ev: PointerEvent) => {
    const x1 = Math.min(origin.x, ev.clientX);
    const y1 = Math.min(origin.y, ev.clientY);
    const x2 = Math.max(origin.x, ev.clientX);
    const y2 = Math.max(origin.y, ev.clientY);
    if (!moved && x2 - x1 + (y2 - y1) < 4) return;
    moved = true;
    Object.assign(box.style, { left: `${x1}px`, top: `${y1}px`, width: `${x2 - x1}px`, height: `${y2 - y1}px`, display: "block" });
    const hit = new Set(opts.additive ?? []);
    for (const { key, el } of items) {
      // only the visual part (icon + label) counts, not the whole cell
      const target = el.querySelector<HTMLElement>("[data-hit]") ?? el;
      const r = target.getBoundingClientRect();
      if (r.right > x1 && r.left < x2 && r.bottom > y1 && r.top < y2) hit.add(key);
    }
    onChange(hit);
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    box.remove();
    document.body.classList.remove("dragging");
  };
  document.body.classList.add("dragging");
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}
