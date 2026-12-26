// "Customize Folder…": pick a folder's color and the icon drawn on it.
import { createSignal, For, Show, untrack } from "solid-js";
import { baseName } from "../api";
import { accentFolder, FOLDER_COLORS, FOLDER_GLYPHS, lookOf, setLook } from "../folders";
import { Sheet } from "./form";
import { FolderIcon } from "./icons";
import { t } from "../i18n";

const [target, setTarget] = createSignal<string | null>(null);
export const customizeFolder = (path: string) => setTarget(path);

function CustomizeSheet(props: { path: string }) {
  const start = untrack(() => lookOf(props.path));
  /** undefined: follows the accent color */
  const [color, setColor] = createSignal<string | undefined>(start.color);
  const [icon, setIcon] = createSignal<string | undefined>(start.icon);
  return (
    <Sheet
      title={t("foldercustom.title", { name: baseName(props.path) || props.path })}
      confirm={t("common.done")}
      onCancel={() => setTarget(null)}
      onSubmit={() => {
        setLook(props.path, { color: color(), icon: icon() });
        setTarget(null);
      }}
    >
      <div class="fc-preview">
        <FolderIcon size={112} color={color()} glyph={icon()} />
      </div>
      <div class="field">
        <span class="field-label">{t("widgets.color")}</span>
        <div class="fc-colors">
          <button
            type="button"
            class={["fc-color", "fc-accent", { on: !color() }]}
            title={t("foldercustom.accent", { name: accentFolder().name })}
            onClick={() => setColor(undefined)}
          />
          <span class="fc-sep" />
          <For each={Object.entries(FOLDER_COLORS)} keyed={([k]) => k}>
            {(c) => (
              <button
                type="button"
                class={["fc-color", { on: color() === c()[0] }]}
                title={c()[1].name}
                style={{ background: `linear-gradient(${c()[1].front[0]}, ${c()[1].back[1]})` }}
                onClick={() => setColor(c()[0])}
              />
            )}
          </For>
        </div>
      </div>
      <div class="field">
        <span class="field-label">{t("foldercustom.icon")}</span>
        <div class="fc-icons">
          <button type="button" class={["fc-icon", { on: !icon() }]} aria-pressed={!icon() ? "true" : "false"} title={t("foldercustom.none")} onClick={() => setIcon(undefined)}>
            <FolderIcon size={36} color={color()} />
          </button>
          <For each={Object.entries(FOLDER_GLYPHS)} keyed={([k]) => k}>
            {(g) => (
              <button type="button" class={["fc-icon", { on: icon() === g()[0] }]} aria-pressed={icon() === g()[0] ? "true" : "false"} title={g()[1].name} onClick={() => setIcon(g()[0])}>
                <FolderIcon size={36} color={color()} glyph={g()[0]} />
              </button>
            )}
          </For>
        </div>
      </div>
      <Show when={start.color || start.icon}>
        <button
          type="button"
          class="btn btn-small fc-reset"
          onClick={() => {
            setColor(undefined);
            setIcon(undefined);
          }}
        >
          {t("foldercustom.reset")}
        </button>
      </Show>
    </Sheet>
  );
}

export function FolderCustomizeHost() {
  return <Show when={target()}>{(p) => <CustomizeSheet path={p()} />}</Show>;
}
