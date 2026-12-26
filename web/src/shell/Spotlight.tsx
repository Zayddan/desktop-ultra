import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { api, dirName, kindOf, type Entry } from "../api";
import { launch } from "../apps/registry";
import { visibleApps, type AppItem } from "../applist";
import { openEntry } from "../fileops";
import { homeDir } from "../state";
import { EntryIcon } from "../ui/fileicon";
import { useModal } from "../ui/focus";
import { IconSearch } from "../ui/icons";
import { t } from "../i18n";

const [open, setOpen] = createSignal(false);
export const openSpotlight = () => setOpen(true);
export const toggleSpotlight = () => setOpen((v) => !v);

type Result =
  | { kind: "app"; app: AppItem; key: string }
  | { kind: "file"; entry: Entry; key: string }
  | { kind: "action"; label: string; run: () => void; key: string };

function Panel() {
  const [query, setQuery] = createSignal("");
  const [files, setFiles] = createSignal<Entry[]>([]);
  const [index, setIndex] = createSignal(0);
  let input: HTMLInputElement | undefined;
  let box: HTMLDivElement | undefined;
  useModal(() => box);
  let timer = 0;
  let seq = 0;

  onSettled(() => {
    input?.focus();
    const onDown = (e: PointerEvent) => !(e.target as HTMLElement).closest(".spotlight") && setOpen(false);
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  });

  function onInput(v: string) {
    setQuery(v);
    setIndex(0);
    clearTimeout(timer);
    const q = v.trim();
    if (q.length < 2) return setFiles([]);
    const mine = ++seq;
    timer = window.setTimeout(() => {
      api.search(q, homeDir()).then(
        (r) => mine === seq && setFiles(r.results.slice(0, 12)),
        () => {}
      );
    }, 160);
  }

  const results = createMemo<Result[]>(() => {
    const q = query().trim().toLowerCase();
    if (!q) return [];
    const out: Result[] = [];
    for (const a of visibleApps()) {
      if (a.name.toLowerCase().includes(q)) out.push({ kind: "app", app: a, key: `app:${a.key}` });
    }
    if (q.startsWith("/")) {
      out.push({ kind: "action", label: t("spotlight.goTo", { path: query().trim() }), run: () => launch("files", { path: query().trim() }), key: "goto" });
    }
    for (const e of files()) out.push({ kind: "file", entry: e, key: e.path });
    // files are looked for in the home folder: elsewhere, on request
    if (q.length >= 2) {
      const text = query().trim();
      out.push({ kind: "action", label: t("spotlight.searchServer", { query: text }), run: () => launch("files", { path: homeDir(), search: text, scope: "server" }), key: "server" });
    }
    return out;
  });

  function run(r: Result | undefined) {
    if (!r) return;
    setOpen(false);
    if (r.kind === "app") r.app.open();
    else if (r.kind === "file") openEntry(r.entry);
    else r.run();
  }

  function onKeyDown(e: KeyboardEvent) {
    const n = results().length;
    if (e.key === "Escape") setOpen(false);
    else if (e.key === "ArrowDown") setIndex((i) => (n ? (i + 1) % n : 0));
    else if (e.key === "ArrowUp") setIndex((i) => (n ? (i - 1 + n) % n : 0));
    else if (e.key === "Enter") run(results()[index()]);
    else return;
    e.preventDefault();
  }

  return (
    <div ref={box} class="spotlight" role="dialog" aria-modal="true" aria-label={t("menubar.searchLabel")} onKeyDown={onKeyDown}>
      <div class="spot-input">
        <IconSearch size={22} />
        <input data-bwignore="true" data-1p-ignore="true" data-lpignore="true" ref={input} role="combobox" aria-expanded={results().length ? "true" : "false"} aria-controls="spot-results" aria-activedescendant={results().length ? `spot-${index()}` : undefined} placeholder={t("shortcuts.search")} value={query()} onInput={(e) => onInput(e.currentTarget.value)} spellcheck={false} />
      </div>
      <Show when={results().length}>
        <div class="spot-results" id="spot-results" role="listbox" aria-label={t("menubar.searchLabel")}>
          <For each={results()} keyed={(r) => r.key}>
            {(r, i) => (
              <button id={`spot-${i()}`} role="option" aria-selected={i() === index() ? "true" : "false"} tabindex="-1" class={["spot-row", { on: i() === index() }]} onPointerMove={() => setIndex(i())} onClick={() => run(r())}>
                <span class="spot-icon">
                  {(() => {
                    const x = r();
                    if (x.kind === "app") return x.app.icon(28);
                    if (x.kind === "file") return <EntryIcon entry={x.entry} size={28} />;
                    return <IconSearch size={18} />;
                  })()}
                </span>
                <span class="spot-text">
                  <span class="spot-name">{(() => { const x = r(); return x.kind === "app" ? x.app.name : x.kind === "file" ? x.entry.name : x.label; })()}</span>
                  <span class="spot-sub">{(() => { const x = r(); return x.kind === "app" ? t("spotlight.app") : x.kind === "file" ? `${kindOf(x.entry)} — ${dirName(x.entry.path).replace(homeDir(), "~")}` : ""; })()}</span>
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

export default function Spotlight() {
  return (
    <Show when={open()}>
      <div class="spot-backdrop">
        <Panel />
      </div>
    </Show>
  );
}
