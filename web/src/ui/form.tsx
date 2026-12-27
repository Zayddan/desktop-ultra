// Building blocks for settings-style screens: grouped rows, switches and a
// sheet (modal form) for multi-field dialogs.
import { onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { t } from "../i18n";
import { useModal } from "./focus";

/** A titled group of rows, like a preferences pane. */
export function Group(props: { title?: string; note?: JSX.Element; children: JSX.Element }) {
  return (
    <section class="pref-group">
      <Show when={props.title}>
        <h3 class="pref-title">{props.title}</h3>
      </Show>
      <div class="pref-box">{props.children}</div>
      <Show when={props.note}>
        <p class="pref-note">{props.note}</p>
      </Show>
    </section>
  );
}

export type Tone = "ok" | "err" | "off";

/** a rounded square with a line glyph (see ui/glyphs.ts) */
export function Tile(props: { glyph: string; tone?: Tone; big?: boolean }) {
  return (
    <span class={["pref-tile", props.tone, { big: props.big }]}>
      <svg viewBox="0 0 24 24" width={props.big ? 19 : 16} height={props.big ? 19 : 16} fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d={props.glyph} />
      </svg>
    </span>
  );
}

/** the card on top of a pane: where things stand, in a line or two */
export function Hero(props: { glyph?: string; tone?: Tone; media?: JSX.Element; title?: JSX.Element; subtitle?: JSX.Element; children?: JSX.Element }) {
  return (
    <section class={["pref-hero", props.tone]}>
      <div class="pref-hero-head">
        {props.media ?? (props.glyph ? <Tile glyph={props.glyph} tone={props.tone} big /> : null)}
        <div class="pref-label">
          <Show when={props.title}>
            <strong>{props.title}</strong>
          </Show>
          <Show when={props.subtitle}>
            <small>{props.subtitle}</small>
          </Show>
        </div>
      </div>
      {props.children}
    </section>
  );
}

let rows = 0;

/** icon, label (and hint) on the left, control on the right */
export function Row(props: { label: JSX.Element; hint?: JSX.Element; children?: JSX.Element; stack?: boolean; icon?: string; tone?: Tone }) {
  // a control without a name of its own has the row's
  const id = `row-${++rows}`;
  const name = (box: HTMLElement) =>
    box.querySelectorAll("select, input, [role=switch]").forEach((el) => {
      if (!el.closest("label") && !el.hasAttribute("aria-label") && !el.hasAttribute("aria-labelledby")) el.setAttribute("aria-labelledby", id);
    });
  let control: HTMLDivElement | undefined;
  onSettled(() => control && name(control));
  return (
    <div class={["pref-row", { stack: props.stack, "has-icon": !!props.icon }]}>
      <div class="pref-row-head">
        <Show when={props.icon}>
          <Tile glyph={props.icon!} tone={props.tone} />
        </Show>
        <div class="pref-label">
          <span id={id}>{props.label}</span>
          <Show when={props.hint}>
            <small>{props.hint}</small>
          </Show>
        </div>
      </div>
      <div ref={control} class="pref-control" role="group" aria-labelledby={id} onFocusIn={(e) => name(e.currentTarget)}>
        {props.children}
      </div>
    </div>
  );
}

export function Switch(props: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      class={["switch", { on: props.on }]}
      role="switch"
      aria-label={props.label}
      aria-checked={props.on ? "true" : "false"}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.on)}
    >
      <span />
    </button>
  );
}

/** Text input without password-manager overlays. */
export function TextInput(props: {
  value: string;
  onInput: (v: string) => void;
  placeholder?: string;
  type?: string;
  disabled?: boolean;
  mono?: boolean;
  autofocus?: boolean;
  ref?: (el: HTMLInputElement) => void;
  autocomplete?: string;
}) {
  return (
    <input
      data-bwignore="true"
      data-1p-ignore="true"
      data-lpignore="true"
      ref={(el) => {
        props.ref?.(el);
        if (props.autofocus) queueMicrotask(() => el.focus());
      }}
      class={["input", { mono: props.mono }]}
      type={props.type ?? "text"}
      value={props.value}
      placeholder={props.placeholder}
      disabled={props.disabled}
      autocomplete={props.autocomplete ?? "off"}
      spellcheck={false}
      onInput={(e) => props.onInput(e.currentTarget.value)}
    />
  );
}

/** Modal form with a title, free content and Cancel / confirm. */
export function Sheet(props: {
  title: string;
  confirm: string;
  /** the first button, Cancel by default */
  cancel?: string;
  danger?: boolean;
  busy?: boolean;
  disabled?: boolean;
  error?: string;
  wide?: boolean;
  onCancel: () => void;
  onSubmit: () => void;
  children: JSX.Element;
}) {
  let box: HTMLFormElement | undefined;
  useModal(() => box);
  return (
    <div class="modal-backdrop" role="dialog" aria-modal="true" aria-label={props.title} onPointerDown={(e) => e.target === e.currentTarget && !props.busy && props.onCancel()}>
      <form
        ref={box}
        class={["sheet", { wide: props.wide }]}
        onSubmit={(e) => {
          e.preventDefault();
          if (!props.busy && !props.disabled) props.onSubmit();
        }}
        onKeyDown={(e) => e.key === "Escape" && !props.busy && props.onCancel()}
      >
        <h3>{props.title}</h3>
        <div class="sheet-body">{props.children}</div>
        <Show when={props.error}>
          <p class="sheet-error" role="alert">{props.error}</p>
        </Show>
        <div class="sheet-actions">
          <button type="button" class="btn" disabled={props.busy} onClick={() => props.onCancel()}>
            {props.cancel ?? t("common.cancel")}
          </button>
          <button type="submit" class={["btn", props.danger ? "btn-danger" : "btn-primary"]} disabled={props.busy || props.disabled}>
            {props.confirm}
          </button>
        </div>
      </form>
    </div>
  );
}

/** label above a control, inside sheets */
export function Field(props: { label: string; hint?: JSX.Element; children: JSX.Element }) {
  return (
    <label class="field">
      <span class="field-label">{props.label}</span>
      {props.children}
      <Show when={props.hint}>
        <small class="field-hint">{props.hint}</small>
      </Show>
    </label>
  );
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
