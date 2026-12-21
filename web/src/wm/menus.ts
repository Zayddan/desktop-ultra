// Menu bar menus provided by the frontmost window's app (File, Edit, View…),
// like on a Mac: each app registers its own, the menu bar shows those of the
// active window.
import { createEffect, createSignal } from "solid-js";
import type { MenuItem } from "../ui/overlays";

export interface AppMenu {
  label: string;
  items: () => MenuItem[];
}

const [sources, setSources] = createSignal<Record<number, () => AppMenu[]>>({});

/** Register window `id`'s menus; returns the unregister function. */
export function provideMenus(id: number, menus: () => AppMenu[]) {
  setSources((s) => ({ ...s, [id]: menus }));
  return () =>
    setSources((s) => {
      const next = { ...s };
      delete next[id];
      return next;
    });
}

export function windowMenus(id: number): AppMenu[] | undefined {
  return sources()[id]?.();
}

/** Standard Edit items acting on the focused text field (inputs, textareas). */
export function textEditItems(): MenuItem[] {
  const run = (cmd: string) => () => document.execCommand(cmd);
  return [
    { label: "Undo", hint: "Ctrl Z", action: run("undo") },
    { label: "Redo", hint: "Ctrl Shift Z", action: run("redo") },
    "separator",
    { label: "Cut", hint: "Ctrl X", action: run("cut") },
    { label: "Copy", hint: "Ctrl C", action: run("copy") },
    { label: "Paste", hint: "Ctrl V", action: () => void pasteText() },
    {
      label: "Select All",
      hint: "Ctrl A",
      action: () => {
        const el = document.activeElement;
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.select();
        else document.execCommand("selectAll");
      },
    },
  ];
}

async function pasteText() {
  const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  try {
    const text = await navigator.clipboard.readText();
    if (el && "setRangeText" in el) {
      el.setRangeText(text, el.selectionStart ?? 0, el.selectionEnd ?? 0, "end");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    } else document.execCommand("insertText", false, text);
  } catch {
    document.execCommand("paste");
  }
}

/** Show these menus while window `win` is in front, for as long as the component lives. */
export function useMenus(win: () => { id: number } | undefined, menus: () => AppMenu[]) {
  createEffect(
    () => win()?.id,
    (id) => (id === undefined ? undefined : provideMenus(id, menus))
  );
}

/** Edit menu for an app whose only text fields are a search and a few inputs. */
export function editMenu(find?: () => void): AppMenu {
  return { label: "Edit", items: () => [...textEditItems(), ...(find ? (["separator", { label: "Find…", action: find }] as MenuItem[]) : [])] };
}
