import { createSignal, Show } from "solid-js";
import { api, type AppManifest } from "../api";
import { GenericAppIcon } from "./icons";

/** An installed app's own icon (an image from its folder), or the generic one. */
export function InstalledAppIcon(props: { app?: Pick<AppManifest, "id" | "version" | "icon">; size?: number; class?: string; src?: string }) {
  const [failed, setFailed] = createSignal(false);
  const url = () => props.src ?? (props.app?.icon ? api.appIconUrl(props.app) : "");
  return (
    <Show when={url() && !failed()} fallback={<GenericAppIcon size={props.size} class={props.class} />}>
      <img
        class={["installed-icon", props.class]}
        src={url()}
        width={props.size ?? 48}
        height={props.size ?? 48}
        alt=""
        draggable={false}
        onError={() => setFailed(true)}
      />
    </Show>
  );
}
