// Containers › Networks: Docker's networks and the containers on each.
import { createSignal, For, onSettled, Show } from "solid-js";
import { api, type Container, type DockerNetwork, type NetworkMember } from "../api";
import { withAdmin } from "../admin";
import { Field, Sheet, TextInput, errText } from "../ui/form";
import { Toolbar } from "../ui/frame";
import { IconChevronDown } from "../ui/icons";
import { confirmAction, toast, toastError } from "../ui/overlays";
import { SearchField } from "../ui/searchfield";
import { t } from "../i18n";

/** containers can't join these two, nor anything else once on them */
const alone = (n: DockerNetwork) => n.name === "host" || n.name === "none";

export function NetworksView(props: { onError: (e: unknown) => void }) {
  const [list, setList] = createSignal<DockerNetwork[] | null>(null);
  const [query, setQuery] = createSignal("");
  const [open, setOpen] = createSignal<string | null>(null);
  const [creating, setCreating] = createSignal(false);
  const [connecting, setConnecting] = createSignal<DockerNetwork | null>(null);

  async function load() {
    try {
      setList((await api.dockerNetworks()).networks);
    } catch (e) {
      props.onError(e);
    }
  }
  onSettled(() => {
    load();
  });

  /** run a change the user confirmed, then show where things stand */
  async function change(run: () => Promise<unknown>, done?: string) {
    try {
      const ok = await withAdmin(async () => {
        await run();
        return true;
      });
      if (ok && done) toast(done);
    } catch (e) {
      toastError(e);
    }
    load();
  }

  async function remove(n: DockerNetwork) {
    if (await confirmAction(t("ctr.removeNetworkTitle", { name: n.name }), t("ctr.removeNetworkText"), t("common.remove"), true)) {
      change(() => api.removeDockerNetwork(n.id));
    }
  }

  const unused = () => (list() ?? []).filter((n) => !n.builtin && !n.containers.length);

  async function prune() {
    const gone = unused();
    if (!(await confirmAction(t("ctr.pruneNetworksTitle"), gone.map((n) => n.name).join(", "), t("common.remove"), true))) return;
    change(async () => {
      for (const n of gone) await api.removeDockerNetwork(n.id);
    }, t("ctr.networksRemoved", { count: gone.length }));
  }

  async function disconnect(n: DockerNetwork, m: NetworkMember) {
    if (await confirmAction(t("ctr.disconnectTitle", { name: m.name, network: n.name }), t("ctr.disconnectText"), t("ctr.disconnect"), true)) {
      change(() => api.disconnectNetwork(n.id, m.id));
    }
  }

  const shown = () => {
    const q = query().trim().toLowerCase();
    return (list() ?? []).filter(
      (n) => !q || n.name.toLowerCase().includes(q) || n.subnets.some((s) => s.includes(q)) || n.containers.some((c) => c.name.toLowerCase().includes(q)),
    );
  };

  return (
    <>
      <Toolbar title={t("ctr.networks")} subtitle={list() ? t("ctr.networkCount", { count: list()!.length }) : t("common.loading")}>
        <button class="btn btn-small" disabled={!list()} onClick={() => setCreating(true)}>
          {t("ctr.newNetwork")}
        </button>
        <button class="btn btn-small" disabled={!unused().length} onClick={prune}>
          {t("ctr.removeUnused")}
        </button>
        <SearchField value={query()} onInput={setQuery} placeholder={t("ctr.searchNetworks")} />
      </Toolbar>
      <div class="ctr-list">
        <Show when={list()} fallback={<div class="placeholder">{t("common.loading")}</div>}>
          <Show when={shown().length} fallback={<div class="placeholder">{t("ctr.noNetworkMatch")}</div>}>
            <div class="upd-rows">
              <For each={shown()} keyed={(n) => n.id}>
                {(n) => {
                  const isOpen = () => open() === n().id;
                  const toggle = () => setOpen(isOpen() ? null : n().id);
                  return (
                    <div class="ctr-net">
                      <div class="ctr-row ctr-img" onClick={toggle}>
                        <button
                          class={["icon-btn ctr-net-toggle", { open: isOpen() }]}
                          aria-expanded={isOpen() ? "true" : "false"}
                          aria-label={t("ctr.networkDetails", { name: n().name })}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggle();
                          }}
                        >
                          <IconChevronDown size={12} />
                        </button>
                        <span class="ctr-name">
                          <strong>{n().name}</strong>
                          <span class="muted ctr-image">
                            {[n().project && `Compose ${n().project}`, n().builtin && t("ctr.builtinNetwork"), n().internal && t("ctr.isolated"), n().subnets.join(", ")].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <span class={["ctr-use", { muted: !n().containers.length }]}>{n().containers.length ? t("ctr.containers", { count: n().containers.length }) : n().builtin ? "" : t("ctr.unused")}</span>
                        <span class="ctr-acts">
                          <Show when={!n().builtin && !n().containers.length}>
                            <button
                              class="link-btn link-danger"
                              onClick={(e) => {
                                e.stopPropagation();
                                remove(n());
                              }}
                            >
                              {t("common.remove")}
                            </button>
                          </Show>
                        </span>
                      </div>
                      <Show when={isOpen()}>
                        <div class="ctr-net-more">
                          <div class="muted ctr-net-facts">
                            <span>
                              {t("ctr.driver")} <code>{n().driver}</code>
                            </span>
                            <Show when={n().gateways.length}>
                              <span>
                                {t("ctr.gateway")} <code>{n().gateways.join(", ")}</code>
                              </span>
                            </Show>
                          </div>
                          <For each={n().containers} keyed={(c) => c.id}>
                            {(c) => (
                              <div class="ctr-net-member">
                                <span class={["ctr-dot", c().running ? "ok" : "off"]} />
                                <span class="ctr-net-name">{c().name}</span>
                                <code class="muted">{c().ip || (c().running ? "—" : t("widgets.state.stopped"))}</code>
                                <Show when={!alone(n())}>
                                  <button class="link-btn link-danger" onClick={() => disconnect(n(), c())}>
                                    {t("ctr.disconnect")}
                                  </button>
                                </Show>
                              </div>
                            )}
                          </For>
                          <Show when={!alone(n())}>
                            <button class="btn btn-small" onClick={() => setConnecting(n())}>
                              {t("ctr.connectContainer")}
                            </button>
                          </Show>
                        </div>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
        </Show>
      </div>
      <Show when={creating()}>
        <NewNetworkSheet onCancel={() => setCreating(false)} onDone={() => (setCreating(false), load())} />
      </Show>
      <Show when={connecting()} keyed>
        {(n) => <ConnectSheet network={n} networks={list() ?? []} onCancel={() => setConnecting(null)} onDone={() => (setConnecting(null), load())} />}
      </Show>
    </>
  );
}

function NewNetworkSheet(props: { onCancel: () => void; onDone: () => void }) {
  const [name, setName] = createSignal("");
  const [subnet, setSubnet] = createSignal("");
  const [gateway, setGateway] = createSignal("");
  const [internal, setInternal] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const ok = await withAdmin(async () => {
        await api.createDockerNetwork({ name: name().trim(), subnet: subnet().trim(), gateway: gateway().trim(), internal: internal() });
        return true;
      });
      if (ok) props.onDone();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={t("ctr.newNetworkTitle")} confirm={t("picker.create")} busy={busy()} disabled={!name().trim()} error={error()} onCancel={props.onCancel} onSubmit={submit}>
      <div class="ctr-run">
        <Field label={t("picker.name")} hint={t("ctr.networkNameHint")}>
          <TextInput value={name()} onInput={setName} placeholder="proxy" mono autofocus />
        </Field>
        <div class="ctr-run-row">
          <Field label={t("ctr.subnet")} hint={t("ctr.subnetHint")}>
            <TextInput value={subnet()} onInput={setSubnet} placeholder="172.30.0.0/24" mono />
          </Field>
          <Field label={t("ctr.gateway")} hint={t("ctr.gatewayHint")}>
            <TextInput value={gateway()} onInput={setGateway} placeholder="172.30.0.1" mono disabled={!subnet().trim()} />
          </Field>
        </div>
        <label class="acct-check">
          <input type="checkbox" checked={internal()} onChange={(e) => setInternal(e.currentTarget.checked)} /> {t("ctr.isolate")}
        </label>
      </div>
    </Sheet>
  );
}

function ConnectSheet(props: { network: DockerNetwork; networks: DockerNetwork[]; onCancel: () => void; onDone: () => void }) {
  const [list, setList] = createSignal<Container[] | null>(null);
  const [id, setId] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");

  onSettled(() => {
    const out = new Set([props.network, ...props.networks.filter(alone)].flatMap((n) => n.containers.map((c) => c.id)));
    api.containers().then(
      (r) => {
        const free = r.containers.filter((c) => !out.has(c.id));
        setList(free);
        setId(free[0]?.id ?? "");
      },
      (e) => setError(errText(e)),
    );
  });

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const ok = await withAdmin(async () => {
        await api.connectNetwork(props.network.id, id());
        return true;
      });
      if (ok) props.onDone();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const project = () => list()?.find((c) => c.id === id())?.project;

  return (
    <Sheet title={t("ctr.connectTitle", { name: props.network.name })} confirm={t("ctr.connect")} busy={busy()} disabled={!id()} error={error()} onCancel={props.onCancel} onSubmit={submit}>
      <Show when={!list() || list()!.length} fallback={<p class="muted">{t("ctr.nothingToConnect")}</p>}>
        <Field label={t("ctr.container")} hint={project() ? t("ctr.connectProjectHint", { project: project()! }) : undefined}>
          <select class="select" value={id()} onChange={(e) => setId(e.currentTarget.value)}>
            <For each={list() ?? []}>{(c) => <option value={c.id}>{c.name}</option>}</For>
          </select>
        </Field>
      </Show>
    </Sheet>
  );
}
