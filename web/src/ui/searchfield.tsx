import { IconSearch } from "./icons";

export function SearchField(props: { value: string; onInput: (v: string) => void; placeholder: string }) {
  return (
    <label class="search-field" data-no-drag>
      <IconSearch size={13} />
      <input
        data-bwignore="true"
        data-1p-ignore="true"
        data-lpignore="true"
        placeholder={props.placeholder}
        value={props.value}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Escape" && props.onInput("")}
        spellcheck={false}
      />
    </label>
  );
}
