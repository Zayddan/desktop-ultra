import { createSignal, onSettled, Show } from "solid-js";
import { api, isImage, type Entry } from "../api";
import { DocIcon, FolderIcon } from "./icons";
import { lookOf } from "../folders";

/** Icon for a file or folder; images get a real thumbnail. */
export function EntryIcon(props: { entry: Entry; size: number }) {
  const [failed, setFailed] = createSignal(false);
  return (
    <Show
      when={isImage(props.entry) && !failed() && props.size >= 32}
      fallback={
        props.entry.dir ? (
          <FolderIcon size={props.size} color={lookOf(props.entry.path).color} glyph={lookOf(props.entry.path).icon} />
        ) : (
          <DocIcon size={props.size} name={props.entry.name} />
        )
      }
    >
      <span class="thumb" style={{ width: `${props.size}px`, height: `${props.size}px` }}>
        <img src={api.thumbUrl(props.entry)} alt="" loading="lazy" draggable="false" onError={() => setFailed(true)} />
      </span>
    </Show>
  );
}

/**
 * Inline name editor (Enter commits, Escape cancels, blur commits), with
 * the name part selected and the extension left alone.
 */
export function InlineRename(props: { name: string; multiline?: boolean; onDone: (name: string | null) => void }) {
  let el: HTMLTextAreaElement | undefined;
  let done = false;
  const finish = (v: string | null) => {
    if (done) return;
    done = true;
    props.onDone(v);
  };
  onSettled(() => {
    if (!el) return;
    el.focus();
    const dot = props.name.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : props.name.length);
    fit();
  });
  const fit = () => {
    if (el && props.multiline) {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    }
  };
  return (
    <textarea data-bwignore="true" data-1p-ignore="true" data-lpignore="true"
      ref={el}
      class={["rename-field", { multiline: !!props.multiline }]}
      rows={1}
      spellcheck={false}
      value={props.name}
      onInput={fit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          finish(e.currentTarget.value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onDblClick={(e) => e.stopPropagation()}
    />
  );
}
