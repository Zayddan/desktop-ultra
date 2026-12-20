import { createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";

/**
 * A plain textarea over a colored copy of its text, with line numbers. The
 * textarea does the editing (undo, selection, IME); the copy under it only shows.
 */
export function CodeArea(props: {
  value: string;
  onInput: (v: string) => void;
  onKeyDown?: JSX.EventHandler<HTMLTextAreaElement, KeyboardEvent>;
  highlight: (text: string) => string;
  /** a line to mark as wrong, 1-based */
  badLine?: number | null;
  ref?: (el: HTMLTextAreaElement) => void;
  label?: string;
}) {
  const html = createMemo(() => props.highlight(props.value) + "\n");
  const count = createMemo(() => props.value.split("\n").length);
  const gutter = createMemo(() => {
    const bad = props.badLine;
    let s = "";
    for (let i = 1; i <= count(); i++) s += i === bad ? `<span class="bad">${i}</span>\n` : `${i}\n`;
    return s;
  });

  return (
    <div class="code-scroll">
      <div class="code-inner">
        <pre class="code-gutter" aria-hidden="true" innerHTML={gutter()} />
        <div class="code-stack">
          {props.badLine && props.badLine <= count() ? <div class="code-mark" style={{ top: `calc(${props.badLine - 1} * var(--code-lh) + var(--code-pad))` }} /> : null}
          <pre class="code-hl" aria-hidden="true" innerHTML={html()} />
          <textarea
            ref={props.ref}
            class="code-input"
            aria-label={props.label}
            wrap="off"
            spellcheck={false}
            autocomplete="off"
            data-bwignore="true"
            data-1p-ignore="true"
            data-lpignore="true"
            value={props.value}
            onInput={(e) => props.onInput(e.currentTarget.value)}
            onKeyDown={props.onKeyDown}
          />
        </div>
      </div>
    </div>
  );
}
