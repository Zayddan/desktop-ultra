import { createSignal, onSettled, Show } from "solid-js";
import { api } from "../api";

const KEY = "du-reloaded-for";
const mine = () => document.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/"]')?.getAttribute("src") ?? "";

const [state, setState] = createSignal<"new" | "stale" | null>(null);
let last = 0;

async function check() {
  if (!mine() || Date.now() - last < 60_000) return;
  last = Date.now();
  const { build } = await api.build().catch(() => ({ build: "" }));
  if (!build || build === mine()) return setState(null);
  // reloaded for this build and still old: a cache keeps the page
  setState(sessionStorage.getItem(KEY) === build ? "stale" : "new");
}

/** signed out, nothing to lose: take the new version at once */
export async function reloadIfOutdated() {
  const { build } = await api.build().catch(() => ({ build: "" }));
  if (!build || !mine() || build === mine() || sessionStorage.getItem(KEY) === build) return;
  sessionStorage.setItem(KEY, build);
  location.reload();
}

async function reload() {
  const { build } = await api.build().catch(() => ({ build: "" }));
  if (build) sessionStorage.setItem(KEY, build);
  location.reload();
}

export function ReloadPrompt() {
  onSettled(() => {
    check();
    const timer = setInterval(check, 10 * 60_000);
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  });
  return (
    <Show when={state()}>
      {(s) => (
        <div class="reload-prompt" role="status">
          <span class="toast-dot" />
          <div class="reload-text">
            <Show
              when={s() === "new"}
              fallback={
                <>
                  <strong>An old copy of Desktop Ultra is still loaded</strong>
                  <span>Your browser or the proxy in front of the server keeps it. Clear its cache, then reload.</span>
                </>
              }
            >
              <strong>Desktop Ultra was updated</strong>
              <span>Reload to use the new version. Open windows will close.</span>
            </Show>
          </div>
          <div class="reload-actions">
            <button class="btn" onClick={() => setState(null)}>Later</button>
            <button class="btn btn-primary" onClick={reload}>Reload</button>
          </div>
        </div>
      )}
    </Show>
  );
}
