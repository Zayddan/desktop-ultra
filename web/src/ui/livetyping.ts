// Typing on an Android keyboard. It keeps the word being typed as a draft, and
// xterm sends it only once it's finished: until then the shell knows nothing of
// it, and the arrows or Tab act on a line without it. Here each change goes to
// the shell at once.

const DEL = "\x7f";

/**
 * What to send so that the shell's line follows the text field, from before to
 * after. The first `fixed` characters can't be replaced any more: the shell's
 * cursor moved since.
 */
export function changes(before: string, after: string, fixed = 0): string {
  const a = [...before];
  const b = [...after];
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  if (same < b.length && same < fixed) return b.slice(a.length).join("");
  return DEL.repeat(a.length - same) + b.slice(same).join("").replace(/\r?\n/g, "\r");
}

/** Sends what's typed in the terminal inside root; returns moved(), to call when the cursor may have moved, and stop(). */
export function liveTyping(root: HTMLElement, send: (data: string) => void) {
  const off = new AbortController();
  let before = "";
  let fixed = 0;
  const listen = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K], field: HTMLTextAreaElement) => void) =>
    root.addEventListener(type, (e) => e.target instanceof HTMLTextAreaElement && fn(e, e.target), { capture: true, signal: off.signal });

  for (const type of ["compositionstart", "compositionupdate", "compositionend"] as const) listen(type, (e) => e.stopPropagation());
  // 229: the keyboard only says that something was typed, the input event says what
  listen("keydown", (e, field) => {
    if (e.keyCode === 229) e.stopPropagation();
    else fixed = [...field.value].length;
  });
  listen("beforeinput", (_, field) => {
    before = field.value;
    fixed = Math.min(fixed, [...before].length);
  });
  listen("input", (e, field) => {
    e.stopPropagation();
    // xterm sends what's pasted itself
    if ((e as InputEvent).inputType === "insertFromPaste") return;
    const data = changes(before, field.value, fixed);
    before = field.value;
    if (data) send(data);
  });

  return {
    moved: () => {
      fixed = [...(root.querySelector("textarea")?.value ?? "")].length;
    },
    stop: () => off.abort(),
  };
}
