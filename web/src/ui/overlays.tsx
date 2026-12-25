// Global overlays: modal dialogs, context menus and notifications. Each is
// driven by a small imperative API so apps can `await askText(...)`.
import { createSignal, For, Show, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { phone } from "../phone";
import { t } from "../i18n";

interface DialogReq {
  title: string;
  message?: string;
  input?: { value: string; select?: [number, number] };
  confirm: string;
  danger?: boolean;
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

function Dialog(props: { req: DialogReq }) {
  let input: HTMLInputElement | undefined;
  let okBtn: HTMLButtonElement | undefined;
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
    <div class="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close(null)}>
      <form
        class="modal"
        onSubmit={(e) => {
          e.preventDefault();
          ok();
        }}
        onKeyDown={(e) => e.key === "Escape" && close(null)}
      >
        <div class="modal-icon">{props.req.danger ? "!" : "?"}</div>
        <h3>{props.req.title}</h3>
        <Show when={props.req.message}>
          <p class="modal-msg">{props.req.message}</p>
        </Show>
        <Show when={props.req.input}>
          <input data-bwignore="true" data-1p-ignore="true" data-lpignore="true" ref={input} class="input" value={value()} onInput={(e) => setValue(e.currentTarget.value)} spellcheck={false} />
        </Show>
        <div class="modal-actions">
          <button type="button" class="btn" onClick={() => close(null)}>
            {t("common.cancel")}
          </button>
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
}

const [menu, setMenu] = createSignal<MenuReq | null>(null);
export const menuOpen = () => menu();

export function openMenu(e: MouseEvent, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  setMenu({ x: e.clientX, y: e.clientY, items });
}

/** Open a dropdown under an element (menu bar menus). */
export function openMenuAt(anchor: HTMLElement, items: MenuItem[], onClose?: () => void) {
  const r = anchor.getBoundingClientRect();
  setMenu({ x: r.left, y: r.bottom + 4, items, anchor, onClose });
}

export function closeMenu() {
  const m = menu();
  setMenu(null);
  m?.onClose?.();
}

function Menu(props: { req: MenuReq }) {
  let el: HTMLDivElement | undefined;
  const [pos, setPos] = createSignal(() => ({ x: props.req.x, y: props.req.y }));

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
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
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

function MenuItems(props: { items: MenuItem[] }) {
  return (
      <For each={props.items}>
        {(it) => {
          if (it === "separator") return <div class="ctx-sep" />;
          if ("header" in it) return <div class="ctx-header">{it.header}</div>;
          if ("submenu" in it) return <SubMenu item={it} />;
          return (
            <button
              class={["ctx-item", { danger: !!it.danger }]}
              role="menuitem"
              disabled={it.disabled}
              onClick={() => {
                closeMenu();
                it.action();
              }}
            >
              <span class="ctx-check">{it.checked ? "✓" : ""}</span>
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
      const r = panel.getBoundingClientRect();
      setFlip({ left: r.right > window.innerWidth - 6, up: Math.max(0, r.bottom - (window.innerHeight - 6)) });
    });
  return (
    <div class="ctx-sub" onPointerEnter={show} onPointerLeave={hide}>
      <button
        class={["ctx-item", { open: open() }]}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open() ? "true" : "false"}
        disabled={props.item.disabled}
        onClick={showNow}
      >
        <span class="ctx-check" />
        <span class="ctx-label">{props.item.label}</span>
        <span class="ctx-arrow">›</span>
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
    <div class="toasts">
      <For each={toasts()} keyed={(t) => t.id}>
        {(t) => (
          <div class={["toast", `toast-${t().kind}`]} onClick={() => setToasts((all) => all.filter((x) => x.id !== t().id))}>
            <span class="toast-dot" />
            <span>{t().text}</span>
          </div>
        )}
      </For>
    </div>
  );
}
