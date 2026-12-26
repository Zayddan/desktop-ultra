import { createSignal, onSettled, Show } from "solid-js";
import type { AppItem } from "../applist";
import { apps } from "../apps/registry";
import { session } from "../state";
import { t } from "../i18n";
import { useModal } from "./focus";

const [shown, setShown] = createSignal<AppItem | null>(null);

export const showAbout = (app: AppItem) => setShown(app);

function AboutPanel(props: { app: AppItem }) {
  let ok: HTMLButtonElement | undefined;
  let box: HTMLDivElement | undefined;
  useModal(() => box);
  const close = () => setShown(null);
  const info = () => props.app.installed;
  // only https: a manifest could hold any scheme
  const homepage = () => (info()?.homepage?.startsWith("https://") ? info()!.homepage! : "");
  onSettled(() => ok?.focus());
  return (
    <div class="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={box} class="modal about-app" role="dialog" aria-modal="true" aria-label={t("menubar.aboutApp", { name: props.app.name })} onKeyDown={(e) => (e.key === "Escape" || e.key === "Enter") && close()}>
        <span class="about-app-icon">{props.app.icon(72)}</span>
        <h3>{props.app.name}</h3>
        <p class="about-app-version">
          <Show when={info()} fallback={<>{t("about.builtIn", { version: session()?.version ?? "" })}</>}>
            {(p) => <>{t("about.version", { version: p().version })}</>}
          </Show>
        </p>
        <Show when={info()?.description ?? (props.app.app ? apps[props.app.app].description : "")}>
          {(d) => <p class="modal-msg">{d()}</p>}
        </Show>
        <Show when={info()}>
          {(p) => (
            <dl class="about-app-facts">
              <Show when={p().author}>
                <dt>{t("about.author")}</dt>
                <dd>{p().author}</dd>
              </Show>
              <Show when={p().license}>
                <dt>{t("about.license")}</dt>
                <dd>{p().license}</dd>
              </Show>
              <Show when={homepage()}>
                <dt>{t("about.website")}</dt>
                <dd>
                  <a href={homepage()} target="_blank" rel="noopener noreferrer">
                    {homepage().replace(/^https:\/\//, "")}
                  </a>
                </dd>
              </Show>
              <dt>ID</dt>
              <dd class="about-app-id">{p().id}</dd>
            </dl>
          )}
        </Show>
        <div class="modal-actions">
          <button ref={ok} class="btn btn-primary" onClick={close}>
            {t("common.ok")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function AboutAppHost() {
  return <Show when={shown()}>{(a) => <AboutPanel app={a()} />}</Show>;
}
