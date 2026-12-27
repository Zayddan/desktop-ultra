// Global overlays: modal dialogs, context menus and notifications. Each is
// driven by a small imperative API so apps can `await askText(...)`.
import { createEffect, createSignal, For, Show, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { phone } from "../phone";
import { useModal, usingKeyboard } from "./focus";
import { t } from "../i18n";

interface DialogReq {
  title: string;
  message?: string;
  input?: { value: string; select?: [number, number] };
  confirm: string;
  danger?: boolean;
  /** a third button, between the two */
  other?: string;
  resolve: (v: string | boolean | null) => void;
}

const [dialog, setDialog] = createSignal<DialogReq | null>(null);

export function askText(title: string, value = "", opts: { confirm?: string; message?: string; selectStem?: boolean } = {}) {
  return new Promise<string | null>((resolve) => {
    let select: [number, number] | undefined;
    if (opts.selectStem) {
      const dot = value.lastIndexOf(".");
      select = [0, dot > 0 ? dot : value.length];
    }
    setDialog({
      title,
      message: opts.message,
      input: { value, select },
      confirm: opts.confirm ?? t("common.ok"),
      resolve: (v) => resolve(typeof v === "string" ? v : null),
    });
  });
}

export function confirmAction(title: string, message: string, confirm = t("common.ok"), danger = false) {
  return new Promise<boolean>((resolve) => {
    setDialog({ title, message, confirm, danger, resolve: (v) => resolve(v === true) });
  });
}

/** closing something with unsaved changes: null keeps it open */
export function askToSave(title: string, message: string) {
  return new Promise<"save" | "discard" | null>((resolve) => {
    setDialog({ title, message, confirm: t("common.save"), other: t("editor.dontSave"), resolve: (v) => resolve(v === true ? "save" : v === "other" ? "discard" : null) });
  });
}

function Dialog(props: { req: DialogReq }) {
  let input: HTMLInputElement | undefined;
  let okBtn: HTMLButtonElement | undefined;
  let box: HTMLFormElement | undefined;
  useModal(() => box);
  const [value, setValue] = createSignal(() => props.req.input?.value ?? "");
  const close = (v: string | boolean | null) => {
    const req = props.req;
    setDialog(null);
    req.resolve(v);
  };
  const ok = () => close(props.req.input ? value().trim() || null : true);

  onSettled(() => {
    if (input) {
      input.focus();
      const s = props.req.input?.select;
      if (s) input.setSelectionRange(s[0], s[1]);
      else input.select();
    } else okBtn?.focus();
  });

  return (
    <div class="modal-backdrop" role={props.req.danger ? "alertdialog" : "dialog"} aria-modal="true" aria-label={props.req.title} onPointerDown={(e) => e.target === e.currentTarget && close(null)}>
      <form
        ref={box}
        class="modal"
        onSubmit={(e) => {
          e.preventDefault();
          ok();
        }}
        onKeyDown={(e) => e.key === "Escape" && close(null)}
      >
        <div class="modal-icon" aria-hidden="true">{props.req.danger ? "!" : "?"}</div>
        <h3>{props.req.title}</h3>
        <Show when={props.req.message}>
          <p class="modal-msg">{props.req.message}</p>
        </Show>
        <Show when={props.req.input}>
          <input data-bwignore="true" data-1p-ignore="true" data-lpignore="true" ref={input} class="input" aria-label={props.req.title} value={value()} onInput={(e) => setValue(e.currentTarget.value)} spellcheck={false} />
        </Show>
        <div class={["modal-actions", { stacked: !!props.req.other }]}>
          <button type="button" class="btn" onClick={() => close(null)}>
            {t("common.cancel")}
          </button>
          <Show when={props.req.other}>
            <button type="button" class="btn" onClick={() => close("other")}>
              {props.req.other}
            </button>
          </Show>
          <button ref={okBtn} type="submit" class={["btn", props.req.danger ? "btn-danger" : "btn-primary"]}>
            {props.req.confirm}
          </button>
        </div>
      </form>
    </div>
  );
}

export function DialogHost() {
  return <Show when={dialog()}>{(d) => <Dialog req={d()} />}</Show>;
}

export type MenuItem =
  | {
      label: string;
      icon?: () => JSX.Element;
      action: () => void;
      disabled?: boolean;
      danger?: boolean;
      checked?: boolean;
      hint?: string;
    }
  | { label: string; icon?: () => JSX.Element; submenu: MenuItem[]; disabled?: boolean }
  | { header: string }
  | "separator";

interface MenuReq {
  x: number;
  y: number;
  items: MenuItem[];
  /** element that opened it (menu bar button): clicking it again closes */
  anchor?: HTMLElement;
  onClose?: () => void;
  /** the arrows left and right go to the menu next to this one */
  onSide?: (dir: 1 | -1) => void;
  /** what had the focus: it gets it back */
  before: Element | null;
}

const [menu, setMenu] = createSignal<MenuReq | null>(null);
export const menuOpen = () => menu();

export function openMenu(e: MouseEvent, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  setMenu({ x: e.clientX, y: e.clientY, items, before: document.activeElement });
}

/** Open a dropdown under an element (menu bar menus). */
export function openMenuAt(anchor: HTMLElement, items: MenuItem[], onClose?: () => void, onSide?: MenuReq["onSide"]) {
  const r = anchor.getBoundingClientRect();
  setMenu({ x: r.left, y: r.bottom + 4, items, anchor, onClose, onSide, before: document.activeElement });
}

export function closeMenu() {
  const m = menu();
  // before the chosen action runs: Copy or Paste act on the field that had it
  if (document.activeElement?.closest(".ctx-menu")) (m?.before as HTMLElement | null)?.focus?.({ preventScroll: true });
  setMenu(null);
  m?.onClose?.();
}

function Menu(props: { req: MenuReq }) {
  let el: HTMLDivElement | undefined;
  const [pos, setPos] = createSignal(() => ({ x: props.req.x, y: props.req.y }));

  // each time: going to the menu beside keeps this component
  createEffect(
    () => props.req,
    () => {
      if (usingKeyboard()) menuButtons(el)[0]?.focus();
    }
  );

  onSettled(() => {
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({
        x: Math.max(4, Math.min(props.req.x, window.innerWidth - r.width - 6)),
        y: Math.max(4, Math.min(props.req.y, window.innerHeight - r.height - 6)),
      });
    }
    const anchor = props.req.anchor;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest?.(".ctx-menu")) return;
      if (anchor && anchor.contains(t)) return; // the anchor toggles itself
      closeMenu();
    };
    // capture phase: a focused terminal (xterm) stops propagation of the keys it handles
    const onKey = (e: KeyboardEvent) => {
      if (!menuKey(e, el, props.req.onSide)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", closeMenu);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", closeMenu);
    };
  });

  return (
    <>
      <div class="ctx-scrim" />
      <div ref={el} class="ctx-menu" role="menu" style={{ left: `${pos().x}px`, top: `${pos().y}px` }} onContextMenu={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
        <MenuItems items={props.req.items} />
      </div>
    </>
  );
}

const menuButtons = (panel?: Element | null) =>
  panel ? [...panel.querySelectorAll<HTMLButtonElement>(":scope > .ctx-item, :scope > .ctx-sub > .ctx-item")].filter((b) => !b.disabled) : [];

/** true when the menu took the key */
function menuKey(e: KeyboardEvent, root: HTMLElement | undefined, onSide: MenuReq["onSide"]): boolean {
  const focus = document.activeElement as HTMLElement | null;
  const panel = focus?.closest<HTMLElement>(".ctx-menu") ?? root;
  const items = menuButtons(panel);
  const at = items.indexOf(focus as HTMLButtonElement);
  const go = (i: number) => items[(i + items.length) % items.length]?.focus();
  switch (e.key) {
    case "Escape":
    case "Tab":
      closeMenu();
      return true;
    case "ArrowDown":
      go(at + 1);
      return true;
    case "ArrowUp":
      go(at < 0 ? -1 : at - 1);
      return true;
    case "Home":
      go(0);
      return true;
    case "End":
      go(-1);
      return true;
    case "ArrowRight":
      if (focus?.getAttribute("aria-haspopup") && at >= 0) {
        const open = menuButtons(focus.parentElement!.querySelector(".ctx-submenu"));
        if (open.length) open[0].focus();
        else focus.click();
      } else onSide?.(1);
      return true;
    case "ArrowLeft":
      if (panel?.classList.contains("ctx-submenu")) panel.parentElement!.querySelector<HTMLElement>(".ctx-item")!.focus();
      else onSide?.(-1);
      return true;
  }
  if (at >= 0 && e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const k = e.key.toLowerCase();
    const next = [...items.slice(at + 1), ...items.slice(0, at + 1)].find((b) => b.querySelector(".ctx-label")?.textContent?.toLowerCase().startsWith(k));
    next?.focus();
    return true;
  }
  return false;
}

function MenuItems(props: { items: MenuItem[] }) {
  return (
      <For each={props.items}>
        {(it) => {
          if (it === "separator") return <div class="ctx-sep" role="separator" />;
          if ("header" in it) return <div class="ctx-header" role="presentation">{it.header}</div>;
          if ("submenu" in it) return <SubMenu item={it} />;
          return (
            <button
              class={["ctx-item", { danger: !!it.danger }]}
              role={it.checked === undefined ? "menuitem" : "menuitemcheckbox"}
              aria-checked={it.checked === undefined ? undefined : it.checked ? "true" : "false"}
              disabled={it.disabled}
              onClick={() => {
                closeMenu();
                it.action();
              }}
            >
              <span class="ctx-check" aria-hidden="true">{it.checked ? "✓" : ""}</span>
              <Show when={it.icon}>
                <span class="ctx-icon">{it.icon!()}</span>
              </Show>
              <span class="ctx-label">{it.label}</span>
              <Show when={it.hint}>
                <span class="ctx-hint">{it.hint}</span>
              </Show>
            </button>
          );
        }}
      </For>
  );
}

const SUBMENU_DELAY = 150; // ms

/** An item opening a nested menu on hover (to the right, or left near the edge). */
function SubMenu(props: { item: Extract<MenuItem, { submenu: MenuItem[] }> }) {
  const [open, setOpen] = createSignal(false);
  const [flip, setFlip] = createSignal({ left: false, up: 0 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  // a short delay so that passing over the item on the way elsewhere
  // doesn't flash the submenu
  const show = () => {
    if (phone()) return;
    clearTimeout(timer);
    if (!props.item.disabled && !open()) timer = setTimeout(() => setOpen(true), SUBMENU_DELAY);
  };
  const showNow = () => {
    clearTimeout(timer);
    if (phone()) setOpen(!open());
    else if (!props.item.disabled) setOpen(true);
  };
  const hide = () => {
    if (phone()) return;
    clearTimeout(timer);
    timer = setTimeout(() => setOpen(false), 180);
  };
  const place = (panel: HTMLDivElement) =>
    queueMicrotask(() => {
      if (usingKeyboard()) menuButtons(panel)[0]?.focus({ preventScroll: true });
      const r = panel.getBoundingClientRect();
      setFlip({ left: r.right > window.innerWidth - 6, up: Math.max(0, r.bottom - (window.innerHeight - 6)) });
    });
  return (
    <div
      class="ctx-sub"
      role="presentation"
      onPointerEnter={show}
      onPointerLeave={hide}
      onFocusOut={(e) => usingKeyboard() && !e.currentTarget.contains(e.relatedTarget as Node | null) && setOpen(false)}
    >
      <button
        class={["ctx-item", { open: open() }]}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open() ? "true" : "false"}
        disabled={props.item.disabled}
        onClick={showNow}
        onFocus={(e) => (e.relatedTarget as HTMLElement | null)?.closest?.(".ctx-submenu") && setOpen(false)}
      >
        <span class="ctx-check" />
        <span class="ctx-label">{props.item.label}</span>
        <span class="ctx-arrow" aria-hidden="true">›</span>
      </button>
      <Show when={open()}>
        <div
          ref={place}
          class={["ctx-menu", "ctx-submenu", { left: flip().left }]}
          role="menu"
          style={{ "margin-top": `${-flip().up}px` }}
        >
          <MenuItems items={props.item.submenu} />
        </div>
      </Show>
    </div>
  );
}

export function MenuHost() {
  return <Show when={menu()}>{(m) => <Menu req={m()} />}</Show>;
}

interface Toast {
  id: number;
  text: string;
  kind: "info" | "error";
}
const [toasts, setToasts] = createSignal<Toast[]>([]);
let toastId = 0;

export function toast(text: string, kind: Toast["kind"] = "info") {
  const id = ++toastId;
  setToasts((t) => [...t.slice(-3), { id, text, kind }]);
  setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 7000 : 3200);
}

export function toastError(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  toast(msg.charAt(0).toUpperCase() + msg.slice(1), "error");
}

export function ToastHost() {
  return (
    <div class="toasts" role="status">
      <For each={toasts()} keyed={(t) => t.id}>
        {(t) => (
          <div class={["toast", `toast-${t().kind}`]} role={t().kind === "error" ? "alert" : undefined} onClick={() => setToasts((all) => all.filter((x) => x.id !== t().id))}>
            <span class="toast-dot" />
            <span>{t().text}</span>
          </div>
        )}
      </For>
    </div>
  );
}
