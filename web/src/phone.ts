// Phones: windows fill the screen, the sidebar slides in, a tap opens. The
// styles are under [data-phone] in styles.css. Touch screens of any size also
// get the long press, which not every browser turns into a context menu.
import { createSignal } from "solid-js";

const query = matchMedia("(max-width: 700px), (max-height: 500px) and (pointer: coarse)");
const [phone, setPhone] = createSignal(query.matches);
export { phone };

/** the main pointer is a finger: no keyboard with Esc, Tab or arrows */
export const touchScreen = matchMedia("(pointer: coarse)").matches;

const LONG_PRESS = 450; // ms, before the browser's own (500)
const SLOP = 10; // px

const mark = () => document.documentElement.toggleAttribute("data-phone", query.matches);

/** The keyboard covers the page on some phones: what fills the screen stops above it. */
function followKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const follow = () => {
    if (vv.scale > 1.01) return; // zoomed in, not a keyboard
    const covered = Math.max(0, window.innerHeight - vv.height);
    document.documentElement.style.setProperty("--keyboard", `${Math.round(covered)}px`);
    document.documentElement.toggleAttribute("data-keyboard", covered > 100);
    if (covered && vv.offsetTop) window.scrollTo(0, 0);
  };
  vv.addEventListener("resize", follow);
  follow();
}

function watchTouch() {
  let timer = 0;
  let start: { x: number; y: number } | null = null;
  let touched = 0; // when a finger was last down
  let pressed = 0; // when a long press last opened a menu
  const recent = (at: number) => performance.now() - at < 1000;

  const cancel = () => {
    clearTimeout(timer);
    start = null;
  };
  window.addEventListener(
    "pointerdown",
    (e) => {
      cancel();
      if (e.pointerType !== "touch") {
        touched = 0;
        return;
      }
      touched = performance.now();
      pressed = 0;
      if (!e.isPrimary) return;
      const target = e.target as HTMLElement;
      if (target.closest("input, textarea, [contenteditable]")) return;
      start = { x: e.clientX, y: e.clientY };
      timer = window.setTimeout(() => {
        const at = start;
        cancel();
        if (!at) return;
        const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, button: 2 });
        // nothing took it: the browser does what it does (selecting text)
        if (!target.dispatchEvent(menu)) pressed = performance.now();
      }, LONG_PRESS);
    },
    true
  );
  window.addEventListener("pointermove", (e) => start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > SLOP && cancel(), true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener(
    "pointerup",
    () => {
      cancel();
      if (touched) touched = performance.now();
      if (pressed) pressed = performance.now();
    },
    true
  );
  // the click and the browser's own menu that follow the long press
  const swallow = (e: Event) => {
    if (!e.isTrusted || !pressed || !recent(pressed)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === "click") pressed = 0;
  };
  window.addEventListener("click", swallow, true);
  window.addEventListener("contextmenu", swallow, true);
  // a finger scrolls: it doesn't drag files
  window.addEventListener("dragstart", (e) => touched && recent(touched) && e.preventDefault(), true);

  // a tap opens what a double click opens with a mouse
  window.addEventListener(
    "click",
    (e) => {
      if (!e.isTrusted || !touched || !recent(touched)) return;
      const item = (e.target as HTMLElement).closest?.("[data-tap-opens]");
      if (!item || (e.target as HTMLElement).closest("input, textarea")) return;
      // once the click has selected it
      setTimeout(() => item.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY })));
    },
    true
  );
}

export function watchPhone() {
  mark();
  query.addEventListener("change", () => {
    mark();
    setPhone(query.matches);
  });
  followKeyboard();
  watchTouch();
}
