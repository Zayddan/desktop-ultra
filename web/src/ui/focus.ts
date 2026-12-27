// Where the keyboard is: which part of the desktop has it, how it moves from
// one to another, and what dialogs do with it.
import { onSettled } from "solid-js";

let last: "pointer" | "key" | "tab" = "pointer";
/** the last thing used was the keyboard: menus take the focus, rings show */
export const usingKeyboard = () => last !== "pointer";
/** the focus is moving because of Tab, not because an app took it */
export const tabbing = () => last === "tab";

window.addEventListener("pointerdown", () => (last = "pointer"), true);
window.addEventListener("keydown", (e) => (last = e.key === "Tab" ? "tab" : "key"), true);

const AREAS = [".window.active", ".menubar", ".dock", ".desktop-icons"];
const kept = new WeakMap<Element, HTMLElement>();

window.addEventListener("focusin", (e) => {
  const el = e.target as HTMLElement;
  const area = el.closest?.(".window, .menubar, .dock, .desktop-icons");
  if (area) kept.set(area, el);
});

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), iframe, [tabindex]:not([tabindex="-1"])';
const visible = (el: HTMLElement) => el.getClientRects().length > 0;
const focusables = (el: Element) => [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((e) => visible(e) && e.tabIndex >= 0);

/** give the focus back to a part of the desktop, where it was in it */
export function enterArea(area: HTMLElement) {
  if (area.contains(document.activeElement)) return;
  const before = kept.get(area);
  const target =
    before && area.contains(before) && visible(before)
      ? before
      : (area.querySelector<HTMLElement>("[data-focus-first]") ?? area.querySelector<HTMLElement>(".sidebar-body .current") ?? (area.hasAttribute("tabindex") ? area : focusables(area)[0]));
  target?.focus({ preventScroll: true });
}

/** F6: the window in front, the menu bar, the Dock, the desktop */
export function nextArea(back: boolean) {
  if (modals.length) return;
  const areas = AREAS.map((s) => document.querySelector<HTMLElement>(s)).filter((a): a is HTMLElement => !!a && visible(a));
  const at = areas.findIndex((a) => a.contains(document.activeElement));
  const next = areas[at < 0 ? 0 : (at + (back ? areas.length - 1 : 1)) % areas.length];
  if (next) enterArea(next);
}

const modals: HTMLElement[] = [];
export const modalOpen = () => modals.length > 0;

/** A dialog keeps the focus while it's open, then gives it back. */
export function useModal(box: () => HTMLElement | undefined) {
  const before = document.activeElement as HTMLElement | null;
  onSettled(() => {
    const el = box();
    if (!el) return;
    modals.push(el);
    // after the dialog's own choice, if it has one
    const first = setTimeout(() => {
      if (!el.contains(document.activeElement)) (el.querySelector<HTMLElement>("input:not(:disabled), select, textarea") ?? focusables(el)[0])?.focus();
    }, 60);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || modals.at(-1) !== el) return;
      const list = focusables(el);
      const at = list.indexOf(document.activeElement as HTMLElement);
      const edge = e.shiftKey ? at <= 0 : at < 0 || at === list.length - 1;
      if (!edge) return;
      e.preventDefault();
      list.at(e.shiftKey ? -1 : 0)?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(first);
      window.removeEventListener("keydown", onKey, true);
      modals.splice(modals.indexOf(el), 1);
      setTimeout(() => {
        const now = document.activeElement;
        if ((!now || now === document.body) && before?.isConnected) before.focus({ preventScroll: true });
      });
    };
  });
}

/** The menu key acts on what is selected in a list that has the focus itself. */
export function menuOfSelected(e: MouseEvent, selected: string) {
  const list = e.currentTarget as HTMLElement;
  if (!usingKeyboard() || e.target !== list) return false;
  const el = list.querySelector<HTMLElement>(selected);
  if (!el) return false;
  e.preventDefault();
  e.stopPropagation();
  menuOf(el);
  return true;
}

function menuOf(el: Element) {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + Math.min(r.width / 2, 120), clientY: r.top + r.height / 2 }));
}

export const openMenuOfFocus = () => document.activeElement && menuOf(document.activeElement);

/** Arrows go from one [data-row] to the next, Enter or Space does what a click does. */
export function rowKeys(e: KeyboardEvent) {
  const target = e.target as HTMLElement;
  if (target.matches("input, textarea, select")) return;
  const rows = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[data-row]")];
  const at = rows.findIndex((r) => r.contains(target));
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[e.key];
  if (to !== undefined && rows.length) rows[Math.max(0, Math.min(rows.length - 1, to))].focus();
  else if ((e.key === "Enter" || e.key === " ") && rows[at] === target) target.click();
  else return;
  e.preventDefault();
}
