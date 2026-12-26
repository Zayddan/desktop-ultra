// Phones: the open windows, to go from one to another or close them.
import { createSignal, For, onSettled, Show } from "solid-js";
import { appOfWindow } from "../applist";
import { apps } from "../apps/registry";
import { useModal } from "../ui/focus";
import { closeMenu } from "../ui/overlays";
import { activeId, focusWindow, requestClose, windows, windowTitle } from "../wm/store";
import { t } from "../i18n";

const [open, setOpen] = createSignal(false);

export function openSwitcher() {
  closeMenu();
  setOpen(true);
}

function Switcher() {
  let box: HTMLDivElement | undefined;
  useModal(() => box);
  onSettled(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
  const list = () => windows.filter((w) => w.anim !== "closing").sort((a, b) => b.z - a.z);
  return (
    <div class="switcher-backdrop" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div ref={box} class="switcher" role="dialog" aria-modal="true" aria-label={t("phone.windows")}>
        <h3>{t("phone.windows")}</h3>
        <Show when={list().length} fallback={<p class="muted switcher-empty">{t("phone.noWindows")}</p>}>
          <For each={list()} keyed={(w) => w.id}>
            {(w) => {
              const app = () => appOfWindow(w());
              const name = () => app()?.name ?? apps[w().app].name;
              return (
                <div class={["switcher-row", { current: activeId() === w().id }]}>
                  <button
                    class="switcher-open"
                    onClick={() => {
                      setOpen(false);
                      focusWindow(w().id);
                    }}
                  >
                    {app() ? app()!.icon(34, "") : apps[w().app].icon({ size: 34 })}
                    <span class="switcher-text">
                      <strong>{name()}</strong>
                      <Show when={windowTitle(w()) !== name()}>
                        <span class="muted">{windowTitle(w())}</span>
                      </Show>
                    </span>
                  </button>
                  <button class="icon-btn" aria-label={t("common.close")} onClick={() => requestClose(w().id)}>
                    ✕
                  </button>
                </div>
              );
            }}
          </For>
        </Show>
      </div>
    </div>
  );
}

export function SwitcherHost() {
  return (
    <Show when={open()}>
      <Switcher />
    </Show>
  );
}
