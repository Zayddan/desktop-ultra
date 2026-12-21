// Containers: what Docker runs on this server. Containers with live CPU and
// memory, their logs, a shell inside them; Compose projects (create, edit
// their compose.yaml, deploy); new containers from an image; images and
// volumes. Docker's socket is root-equivalent: when this account may not use
// it (the docker group), the server goes through administrative access.
import { createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import {
  api,
  ApiError,
  baseName,
  dirName,
  formatDate,
  formatSize,
  type ComposeJob,
  type ComposeProject,
  type Container,
  type ContainerDetails,
  type ContainerStats,
  type DockerImage,
  type DockerInfo,
  type DockerVolume,
  type ImagePull,
  type LogLine,
  type RunSpec,
} from "../api";
import { requestAdmin, withAdmin } from "../admin";
import { homeDir } from "../state";
import { Field, Sheet, TextInput, errText } from "../ui/form";
import { ContainersAppIcon, IconBox, IconCheck, IconChevronDown, IconCylinder, IconLayers, IconLock, IconPlay, IconPlus, IconSearch, IconStack, IconStop, IconWarning } from "../ui/icons";
import { askText, confirmAction, openMenu, openMenuAt, toast, toastError, type MenuItem } from "../ui/overlays";
import { pickFile, pickFolder } from "../ui/filepicker";
import { Sidebar, SideItem, SideTitle, Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";
import { CodeArea } from "../ui/codearea";
import { cleanError, errorLine, highlightYaml } from "../ui/yaml";
import { launch } from "./registry";
import { confirmOverwrite } from "../fileops";
import type { WinState } from "../wm/store";

type View = { kind: "containers" } | { kind: "images" } | { kind: "volumes" } | { kind: "project"; name: string };
type Action = "start" | "stop" | "restart" | "pause" | "unpause" | "kill";

/** a Compose project: from its containers' labels, or opened in this app */
interface Project {
  name: string;
  dir?: string;
  file?: string;
  total: number;
  up: number;
  /** in this app's list (created or opened here) */
  saved: boolean;
}

const isUp = (c: Container) => c.state === "running" || c.state === "restarting" || c.state === "paused";
const shortId = (id: string) => id.replace(/^sha256:/, "").slice(0, 12);
const pct = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)}%`;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const PROJECT_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

function dot(c: { state: string; health?: string }) {
  if (c.health === "unhealthy" || c.state === "dead") return "err";
  if (c.state === "running") return c.health === "starting" ? "warn" : "ok";
  if (c.state === "paused" || c.state === "restarting") return "warn";
  return "off";
}

/** "Up 2 hours (healthy)" -> "Up 2 hours" (health has its own badge) */
const statusText = (c: Container) => c.status.replace(/\s*\((healthy|unhealthy|health: starting)\)/, "");

/** "My Site!" -> "my-site": what Compose accepts as a project name */
const toProjectName = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 63);

/** what the parts below need from the app */
interface Ctx {
  stats: () => Record<string, ContainerStats>;
  busy: (key: string) => boolean;
  act: (c: Container, a: Action) => void;
  remove: (c: Container) => void;
  shell: (c: Container) => void;
  openProject: (name: string) => void;
}

export default function Containers(props: { win: WinState }) {
  const [info, setInfo] = createSignal<DockerInfo | null>(null);
  const [locked, setLocked] = createSignal(false);
  const [error, setError] = createSignal("");
  const [view, setView] = createSignal<View>(untrack(() => (props.win.props.project ? { kind: "project", name: String(props.win.props.project) } : { kind: "containers" })));
  const [list, setList] = createSignal<Container[] | null>(null);
  const [stats, setStats] = createSignal<Record<string, ContainerStats>>({});
  const [saved, setSaved] = createSignal<ComposeProject[]>([]);
  const [busy, setBusy] = createSignal<Set<string>>(new Set());
  const [sheet, setSheet] = createSignal<null | "run" | "new">(null);

  const ready = () => gate() === "ok";
  /** what the window shows: the app, or one screen saying why not */
  const gate = () => {
    const i = info();
    if (!i) return error() ? "error" : "loading";
    if (!i.installed) return "missing";
    if (i.running === false) return "stopped";
    if (locked()) return "locked";
    if (i.error) return "error";
    return "ok";
  };
  const [starting, setStarting] = createSignal(false);
  async function startDocker() {
    setStarting(true);
    try {
      let done = false;
      await withAdmin(async () => {
        await api.serviceAction("docker.service", "start");
        done = true;
      });
      if (!done) return;
      // the daemon takes a moment to open its socket
      for (let n = 0; n < 20; n++) {
        const i = await api.dockerInfo();
        if (i.running !== false) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      await loadInfo();
    } catch (e) {
      toastError(e);
    } finally {
      setStarting(false);
    }
  }

  async function loadInfo() {
    try {
      const i = await api.dockerInfo();
      setInfo(i);
      setLocked(!!i.locked);
      setError("");
      if (i.installed && i.running !== false && !i.locked && !i.error) loadList();
    } catch (e) {
      setError(errText(e));
    }
  }

  /** an answer from the server: locked again, or Docker stopped */
  function failed(e: unknown) {
    if (e instanceof ApiError && e.code === "admin_required") setLocked(true);
    else if (e instanceof ApiError && e.code === "docker_down") loadInfo();
    else setError(errText(e));
  }

  async function loadList() {
    try {
      const l = (await api.containers()).containers;
      setList(l);
      setError("");
      if (l.some(isUp)) loadStats();
    } catch (e) {
      failed(e);
    }
  }
  let statsBusy = false;
  async function loadStats() {
    if (statsBusy) return;
    statsBusy = true;
    try {
      setStats((await api.containerStats()).stats);
    } catch {
      /* the list says what's wrong */
    } finally {
      statsBusy = false;
    }
  }

  async function loadSaved() {
    try {
      const p = await api.getPref<{ projects?: ComposeProject[] }>("containers");
      setSaved(Array.isArray(p.projects) ? p.projects : []);
    } catch {
      /* no list yet */
    }
  }
  function saveProjects(next: ComposeProject[]) {
    setSaved(next);
    api.putPref("containers", { projects: next }).catch(toastError);
  }

  async function unlock() {
    if (await requestAdmin()) {
      setLocked(false);
      setError("");
      loadInfo();
    }
  }

  onSettled(() => {
    loadInfo();
    loadSaved();
    const t = setInterval(() => ready() && loadList(), 3000);
    return () => clearInterval(t);
  });

  const projects = createMemo(() => {
    const m = new Map<string, Project>();
    for (const c of list() ?? []) {
      if (!c.project) continue;
      const p = m.get(c.project) ?? { name: c.project, dir: c.workingDir, file: c.configFiles?.split(",")[0], total: 0, up: 0, saved: false };
      p.total++;
      if (isUp(c)) p.up++;
      m.set(c.project, p);
    }
    for (const s of saved()) {
      const p = m.get(s.name);
      if (p) {
        p.saved = true;
        p.dir ??= s.dir;
        p.file ??= s.file;
      } else m.set(s.name, { name: s.name, dir: s.dir, file: s.file, total: 0, up: 0, saved: true });
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  });

  function mark(key: string, on: boolean) {
    setBusy((s) => {
      const n = new Set(s);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });
  }

  async function act(c: Container, action: Action) {
    mark(c.id, true);
    try {
      await withAdmin(() => api.containerAction(c.id, action));
      await loadList();
    } catch (e) {
      toastError(e);
    } finally {
      mark(c.id, false);
    }
  }

  async function remove(c: Container) {
    const ok = await confirmAction(
      `Remove ${c.name}?`,
      isUp(c) ? "It's stopped first. Its volumes and its image are kept." : "Its volumes and its image are kept.",
      "Remove",
      true,
    );
    if (!ok) return;
    mark(c.id, true);
    try {
      await withAdmin(() => api.removeContainer(c.id));
      await loadList();
      toast(`Removed ${c.name}.`);
    } catch (e) {
      toastError(e);
    } finally {
      mark(c.id, false);
    }
  }

  function shell(c: Container) {
    if (!SAFE_NAME.test(c.name)) return;
    // bash when the image has it; sudo asks for the password in the terminal
    const sudo = info()?.access === "direct" ? "" : "sudo ";
    launch("terminal", { run: `exec ${sudo}docker exec -it ${c.name} sh -c 'command -v bash >/dev/null && exec bash || exec sh'` });
  }

  const ctx: Ctx = {
    stats,
    busy: (k) => busy().has(k),
    act,
    remove,
    shell,
    openProject: (name) => setView({ kind: "project", name }),
  };

  async function openExisting() {
    const file = await pickFile({ title: "Open a Compose Project", message: "Choose its compose file (compose.yaml, docker-compose.yml…).", extensions: ["yaml", "yml"], confirm: "Open" });
    if (!file) return;
    const dir = dirName(file);
    const name = await askText("Project Name", toProjectName(baseName(dir)) || "project", {
      message: "Lowercase letters, digits, - and _. Compose labels its containers with it.",
      confirm: "Add Project",
    });
    if (!name) return;
    if (!PROJECT_NAME.test(name)) {
      toast("Invalid project name: lowercase letters, digits, - and _", "error");
      return;
    }
    if (projects().some((p) => p.name === name)) {
      toast(`There's already a project named ${name}.`, "error");
      return;
    }
    saveProjects([...saved(), { name, dir, file }]);
    setView({ kind: "project", name });
  }

  const running = () => (list() ?? []).filter(isUp).length;

  useMenus(() => props.win, () => [
    {
      label: "File",
      items: () => [
        { label: "New Container…", disabled: !ready(), action: () => setSheet("run") },
        { label: "New Project…", disabled: !ready(), action: () => setSheet("new") },
        { label: "Open Existing Project…", disabled: !ready(), action: openExisting },
      ],
    },
    editMenu(),
    {
      label: "View",
      items: () => [
        { label: "Containers", checked: view().kind === "containers", disabled: !ready(), action: () => setView({ kind: "containers" }) },
        { label: "Images", checked: view().kind === "images", disabled: !ready(), action: () => setView({ kind: "images" }) },
        { label: "Volumes", checked: view().kind === "volumes", disabled: !ready(), action: () => setView({ kind: "volumes" }) },
        {
          label: "Projects",
          disabled: !ready() || !projects().length,
          submenu: projects().map((p) => ({ label: p.name, checked: projectName() === p.name, action: () => setView({ kind: "project", name: p.name }) })),
        },
        "separator",
        { label: "Refresh", action: () => (loadInfo(), loadList(), loadSaved()) },
      ],
    },
  ]);
  const projectName = () => {
    const v = view();
    return v.kind === "project" ? v.name : "";
  };

  return (
    <Show when={gate() === "ok"} fallback={<Gate state={gate()} info={info()} error={error()} starting={starting()} onUnlock={unlock} onStart={startDocker} onRetry={() => (setError(""), loadInfo())} />}>
    <div class="ctr">
      <Sidebar app="containers">
        <SideItem icon={<IconBox size={16} />} label="Containers" count={list() ? `${running()}/${list()!.length}` : ""} current={view().kind === "containers"} onClick={() => setView({ kind: "containers" })} />
        <SideItem icon={<IconLayers size={16} />} label="Images" current={view().kind === "images"} onClick={() => setView({ kind: "images" })} />
        <SideItem icon={<IconCylinder size={16} />} label="Volumes" current={view().kind === "volumes"} onClick={() => setView({ kind: "volumes" })} />
        <div class="side-section ctr-projects">
          <SideTitle
            action={
              <button
                class="icon-btn"
                title="New or existing project"
                disabled={!ready()}
                onClick={(e) =>
                  openMenuAt(e.currentTarget, [
                    { label: "New Project…", action: () => setSheet("new") },
                    { label: "Open Existing Project…", action: openExisting },
                  ])
                }
              >
                <IconPlus size={12} />
              </button>
            }
          >
            Projects
          </SideTitle>
          <For each={projects()} keyed={(p) => p.name}>
            {(p) => (
              <SideItem
                icon={<IconStack size={16} />}
                label={p().name}
                count={p().total ? `${p().up}/${p().total}` : ""}
                current={projectName() === p().name}
                title={p().dir}
                onClick={() => setView({ kind: "project", name: p().name })}
              />
            )}
          </For>
          <Show when={ready() && list() && !projects().length}>
            <div class="side-empty">No Compose project yet</div>
          </Show>
        </div>
      </Sidebar>

      <section class="app-main ctr-main">
        <Show when={info()}>
          {(i) => (
                <>
                  <Show when={error()}>
                    <div class="banner banner-err ctr-banner">
                      <IconWarning size={16} />
                      <span>{error()}</span>
                      <button class="btn btn-small" onClick={() => (setError(""), loadInfo())}>
                        Try Again
                      </button>
                    </div>
                  </Show>
                  <Show when={view().kind === "containers"}>
                    <ContainersView ctx={ctx} list={list()} version={i().version} onRun={() => setSheet("run")} onChanged={loadList} />
                  </Show>
                  <Show when={view().kind === "images"}>
                    <ImagesView onError={failed} onRun={() => setSheet("run")} />
                  </Show>
                  <Show when={view().kind === "volumes"}>
                    <VolumesView onError={failed} />
                  </Show>
                  <Show when={projectName()} keyed>
                    {(name) => (
                      <ProjectView
                        ctx={ctx}
                        name={name}
                        project={projects().find((p) => p.name === name)}
                        containers={(list() ?? []).filter((c) => c.project === name)}
                        onChanged={loadList}
                        onForget={() => {
                          saveProjects(saved().filter((s) => s.name !== name));
                          setView({ kind: "containers" });
                        }}
                      />
                    )}
                  </Show>
                </>
          )}
        </Show>
      </section>

      <Show when={sheet() === "run"}>
        <RunSheet
          onCancel={() => setSheet(null)}
          onDone={(name, warning) => {
            setSheet(null);
            setView({ kind: "containers" });
            loadList();
            if (warning) toast(`${name} was created, but it didn't start: ${warning}`, "error");
            else toast(`Started ${name}.`);
          }}
        />
      </Show>
      <Show when={sheet() === "new"}>
        <NewProjectSheet
          taken={(n) => projects().some((p) => p.name === n)}
          onCancel={() => setSheet(null)}
          onCreated={(p) => {
            setSheet(null);
            saveProjects([...saved().filter((s) => s.name !== p.name), p]);
            setView({ kind: "project", name: p.name });
          }}
        />
      </Show>
    </div>
    </Show>
  );
}

/** the whole window when Containers can't work yet: why, and what to do */
function Gate(props: { state: string; info: DockerInfo | null; error: string; starting: boolean; onUnlock: () => void; onStart: () => void; onRetry: () => void }) {
  return (
    <div class="ctr-gate" data-drag-region>
      <Show when={props.state === "loading"}>
        <span class="ctr-spinner" />
      </Show>
      <Show when={props.state === "missing"}>
        <ContainersAppIcon size={72} />
        <h2>Docker isn't installed</h2>
        <p>Containers manages Docker containers, images and Compose projects. Install Docker Engine on this server to use it.</p>
        <div class="ctr-gate-actions">
          <button class="btn btn-primary" onClick={() => launch("packages", { query: "docker" })}>
            Find Docker in Packages…
          </button>
          <button class="btn" onClick={props.onRetry}>
            Check Again
          </button>
        </div>
      </Show>
      <Show when={props.state === "stopped"}>
        <ContainersAppIcon size={72} />
        <h2>Docker isn't running</h2>
        <p>It is installed, but its service is stopped. Start it to see and manage the containers.</p>
        <div class="ctr-gate-actions">
          <button class="btn btn-primary" disabled={props.starting} onClick={props.onStart}>
            {props.starting ? "Starting…" : "Start Docker"}
          </button>
          <button class="btn" onClick={() => launch("services", { unit: "docker.service" })}>
            Open in Services
          </button>
        </div>
      </Show>
      <Show when={props.state === "locked"}>
        <IconLock size={34} />
        <h2>Docker needs administrative access</h2>
        <p>This account isn't in the docker group. Unlock to see and manage the containers, or add the account to the group in Users.</p>
        <div class="ctr-gate-actions">
          <button class="btn btn-primary" onClick={props.onUnlock}>
            Unlock…
          </button>
        </div>
      </Show>
      <Show when={props.state === "error"}>
        <IconWarning size={34} />
        <h2>Docker didn't answer</h2>
        <p class="ctr-gate-error">{props.info?.error || props.error}</p>
        <div class="ctr-gate-actions">
          <button class="btn" onClick={props.onRetry}>
            Try Again
          </button>
        </div>
      </Show>
    </div>
  );
}

function ContainersView(props: { ctx: Ctx; list: Container[] | null; version?: string; onRun: () => void; onChanged: () => void }) {
  const [filter, setFilter] = createSignal<"running" | "all">("all");
  const [query, setQuery] = createSignal("");

  const shown = createMemo(() => {
    const q = query().trim().toLowerCase();
    return (props.list ?? []).filter(
      (c) =>
        (filter() === "all" || isUp(c)) &&
        (!q || c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q) || (c.project ?? "").toLowerCase().includes(q)),
    );
  });
  const stopped = () => (props.list ?? []).filter((c) => c.state === "exited" || c.state === "created" || c.state === "dead").length;

  async function pruneStopped() {
    const n = stopped();
    const ok = await confirmAction(`Remove ${plural(n, "stopped container")}?`, "Containers that aren't running are removed. Their volumes and images are kept.", "Remove", true);
    if (!ok) return;
    try {
      const r = await withAdmin(() => api.dockerPrune("containers"));
      if (r) toast(`Removed ${plural(r.removed, "container")}${r.space ? `, ${formatSize(r.space)} freed` : ""}.`);
      props.onChanged();
    } catch (e) {
      toastError(e);
    }
  }

  return (
    <>
      <Toolbar
        title="Containers"
        subtitle={props.list ? `${(props.list ?? []).filter(isUp).length} running · ${(props.list ?? []).length} in all${props.version ? ` · Docker ${props.version}` : ""}` : "Loading…"}
      >
        <div class="segmented segmented-text">
          <button class={{ on: filter() === "all" }} onClick={() => setFilter("all")}>
            All
          </button>
          <button class={{ on: filter() === "running" }} onClick={() => setFilter("running")}>
            Running
          </button>
        </div>
        <button class="btn btn-small" disabled={!stopped()} onClick={pruneStopped}>
          Remove Stopped…
        </button>
        <button class="btn btn-small btn-primary" onClick={props.onRun}>
          <IconPlus size={12} /> Run Container…
        </button>
        <SearchField value={query()} onInput={setQuery} placeholder="Search containers" />
      </Toolbar>
      <ContainerList
        ctx={props.ctx}
        containers={shown()}
        grouped
        empty={(props.list ?? []).length ? "No container matches." : "No container on this server yet."}
        loading={!props.list}
      />
    </>
  );
}

function SearchField(props: { value: string; onInput: (v: string) => void; placeholder: string }) {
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

/** the rows, grouped by project or not, and the selected one's pane */
function ContainerList(props: { ctx: Ctx; containers: Container[]; grouped?: boolean; empty: string; loading?: boolean }) {
  const [selected, setSelected] = createSignal<string | null>(null);
  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set());

  /** Compose projects first (by name), then the other containers */
  const groups = createMemo(() => {
    if (!props.grouped) return [{ project: "", items: props.containers }];
    const by = new Map<string, Container[]>();
    for (const c of props.containers) {
      const k = c.project ?? "";
      by.set(k, [...(by.get(k) ?? []), c]);
    }
    return [...by.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b))).map(([project, items]) => ({ project, items }));
  });
  const current = () => props.containers.find((c) => c.id === selected()) ?? null;

  const menu = (c: Container): MenuItem[] => [
    ...(isUp(c)
      ? ([
          { label: "Stop", action: () => props.ctx.act(c, "stop") },
          { label: "Restart", action: () => props.ctx.act(c, "restart") },
          c.state === "paused" ? { label: "Resume", action: () => props.ctx.act(c, "unpause") } : { label: "Pause", action: () => props.ctx.act(c, "pause") },
          { label: "Force Stop", action: () => props.ctx.act(c, "kill") },
        ] as MenuItem[])
      : ([{ label: "Start", action: () => props.ctx.act(c, "start") }] as MenuItem[])),
    "separator",
    { label: "Show Logs", action: () => setSelected(c.id) },
    { label: "Open Shell", disabled: c.state !== "running", action: () => props.ctx.shell(c) },
    ...(c.project ? ([{ label: `Open Project ${c.project}`, action: () => props.ctx.openProject(c.project!) }] as MenuItem[]) : []),
    "separator",
    { label: "Copy ID", action: () => navigator.clipboard.writeText(c.id) },
    { label: "Remove…", action: () => props.ctx.remove(c) },
  ];

  const toggle = (p: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  return (
    <div class={["ctr-split", { "has-pane": !!current() }]}>
      <div class="ctr-list">
        <Show when={!props.loading} fallback={<div class="placeholder">Loading…</div>}>
          <Show when={props.containers.length} fallback={<div class="placeholder">{props.empty}</div>}>
            <For each={groups()} keyed={(g) => g.project}>
              {(g) => {
                const up = () => g().items.filter(isUp).length;
                const open = () => !collapsed().has(g().project);
                return (
                  <section class="ctr-group">
                    <Show when={props.grouped}>
                      <Show
                        when={g().project}
                        fallback={
                          <Show when={groups().length > 1}>
                            <h4 class="ctr-group-head plain">Other Containers</h4>
                          </Show>
                        }
                      >
                        <div class="ctr-group-head">
                          <button class={["ctr-chevron", { open: open() }]} aria-label={open() ? "Collapse" : "Expand"} onClick={() => toggle(g().project)}>
                            <IconChevronDown size={12} />
                          </button>
                          <span class={["ctr-dot", up() === g().items.length ? "ok" : up() ? "warn" : "off"]} />
                          <button class="link-btn ctr-group-name" title="Open the project" onClick={() => props.ctx.openProject(g().project)}>
                            {g().project}
                          </button>
                          <span class="muted">
                            Compose · {up()}/{g().items.length} running
                          </span>
                        </div>
                      </Show>
                    </Show>
                    <Show when={open()}>
                      <div class="upd-rows ctr-rows">
                        <For each={g().items} keyed={(c) => c.id}>
                          {(c) => (
                            <div
                              class={["ctr-row", { selected: selected() === c().id, busy: props.ctx.busy(c().id) }]}
                              onClick={() => setSelected(selected() === c().id ? null : c().id)}
                              onContextMenu={(e) => openMenu(e, menu(c()))}
                            >
                              <span class={["ctr-dot", dot(c())]} title={c().state} />
                              <span class="ctr-name">
                                <strong>{c().service ?? c().name}</strong>
                                <span class="muted ctr-image">{c().image}</span>
                              </span>
                              <span class="ctr-ports">
                                <For each={c().ports.filter((p) => p.public)}>
                                  {(p) => (
                                    <a
                                      class="ctr-port"
                                      href={`http://${location.hostname}:${p.public}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      title={`Open port ${p.public} (container port ${p.private}/${p.type})`}
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {p.public}
                                    </a>
                                  )}
                                </For>
                              </span>
                              <span class="ctr-num" title="CPU">
                                {props.ctx.stats()[c().id] ? pct(props.ctx.stats()[c().id].cpu) : ""}
                              </span>
                              <span class="ctr-num" title="Memory">
                                {props.ctx.stats()[c().id] ? formatSize(props.ctx.stats()[c().id].mem) : ""}
                              </span>
                              <span class="ctr-status muted">
                                {statusText(c())}
                                <Show when={c().health}>
                                  <span class={["badge", "ctr-health", c().health!]}>{c().health}</span>
                                </Show>
                              </span>
                              <span class="ctr-acts" onClick={(e) => e.stopPropagation()}>
                                <Show
                                  when={isUp(c())}
                                  fallback={
                                    <button class="icon-btn" title="Start" disabled={props.ctx.busy(c().id)} onClick={() => props.ctx.act(c(), "start")}>
                                      <IconPlay size={13} />
                                    </button>
                                  }
                                >
                                  <button class="icon-btn" title="Stop" disabled={props.ctx.busy(c().id)} onClick={() => props.ctx.act(c(), "stop")}>
                                    <IconStop size={13} />
                                  </button>
                                </Show>
                                <button class="icon-btn" title="More" onClick={(e) => openMenu(e, menu(c()))}>
                                  ⋯
                                </button>
                              </span>
                            </div>
                          )}
                        </For>
                      </div>
                    </Show>
                  </section>
                );
              }}
            </For>
          </Show>
        </Show>
      </div>
      <Show when={current()}>
        {(c) => (
          <ContainerPane
            container={c()}
            stats={props.ctx.stats()[c().id]}
            busy={props.ctx.busy(c().id)}
            onAct={(a) => props.ctx.act(c(), a)}
            onRemove={() => props.ctx.remove(c())}
            onShell={() => props.ctx.shell(c())}
            onClose={() => setSelected(null)}
          />
        )}
      </Show>
    </div>
  );
}

function ContainerPane(props: {
  container: Container;
  stats?: ContainerStats;
  busy: boolean;
  onAct: (a: "start" | "stop" | "restart") => void;
  onRemove: () => void;
  onShell: () => void;
  onClose: () => void;
}) {
  const [view, setView] = createSignal<"logs" | "details">("logs");
  return (
    <aside class="ctr-pane">
      <header class="ctr-pane-head">
        <span class={["ctr-dot", dot(props.container)]} />
        <div class="ctr-pane-title">
          <h3>{props.container.name}</h3>
          <p class="muted">
            {props.container.image} · {statusText(props.container)}
          </p>
        </div>
        <button class="icon-btn" title="Close" onClick={props.onClose}>
          ✕
        </button>
      </header>
      <div class="ctr-pane-acts">
        <Show
          when={isUp(props.container)}
          fallback={
            <button class="btn btn-small btn-primary" disabled={props.busy} onClick={() => props.onAct("start")}>
              Start
            </button>
          }
        >
          <button class="btn btn-small" disabled={props.busy} onClick={() => props.onAct("stop")}>
            Stop
          </button>
        </Show>
        <button class="btn btn-small" disabled={props.busy} onClick={() => props.onAct("restart")}>
          Restart
        </button>
        <button class="btn btn-small" disabled={props.container.state !== "running"} onClick={props.onShell}>
          Open Shell
        </button>
        <button class="btn btn-small ctr-remove" disabled={props.busy} onClick={props.onRemove}>
          Remove…
        </button>
        <span class="toolbar-spacer" />
        <Show when={props.stats}>
          {(s) => (
            <span class="muted ctr-pane-stats">
              CPU {pct(s().cpu)} · {formatSize(s().mem)}
              {s().memLimit ? ` of ${formatSize(s().memLimit)}` : ""}
            </span>
          )}
        </Show>
      </div>
      <div class="ctr-pane-tabs">
        <div class="segmented segmented-text">
          <button class={{ on: view() === "logs" }} onClick={() => setView("logs")}>
            Logs
          </button>
          <button class={{ on: view() === "details" }} onClick={() => setView("details")}>
            Details
          </button>
        </div>
      </div>
      <Show when={view() === "logs"} fallback={<DetailsView id={props.container.id} />}>
        <LogsView id={props.container.id} />
      </Show>
    </aside>
  );
}

const timeFmt = new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

function LogsView(props: { id: string }) {
  const [lines, setLines] = createSignal<LogLine[]>([]);
  const [error, setError] = createSignal("");
  const [loaded, setLoaded] = createSignal(false);
  let cursor = "";
  let el: HTMLDivElement | undefined;
  let stick = true;
  let busy = false;

  async function poll() {
    if (busy) return;
    busy = true;
    try {
      const r = await api.containerLogs(props.id, cursor || undefined);
      if (r.lines.length) {
        setLines((l) => [...l, ...r.lines].slice(-3000));
        if (stick) requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight));
      }
      cursor = r.cursor || cursor;
      setError("");
    } catch (e) {
      setError(errText(e));
    } finally {
      busy = false;
      setLoaded(true);
    }
  }

  onSettled(() => {
    poll();
    const t = setInterval(poll, 2000);
    return () => clearInterval(t);
  });

  return (
    <div
      class="ctr-logs"
      ref={el}
      onScroll={(e) => {
        const t = e.currentTarget;
        stick = t.scrollTop + t.clientHeight >= t.scrollHeight - 12;
      }}
    >
      <Show when={error()}>
        <p class="ctr-logs-err">{error()}</p>
      </Show>
      <Show when={loaded() && !lines().length && !error()}>
        <p class="muted ctr-logs-empty">No output yet.</p>
      </Show>
      <For each={lines()}>
        {(l) => (
          <div class={["ctr-log", { err: l.err }]}>
            <span class="ctr-log-t">{timeFmt.format(l.t)}</span>
            <span class="ctr-log-text">{l.text}</span>
          </div>
        )}
      </For>
    </div>
  );
}

function DetailsView(props: { id: string }) {
  const [d, setD] = createSignal<ContainerDetails | null>(null);
  const [error, setError] = createSignal("");
  const [showEnv, setShowEnv] = createSignal(false);

  onSettled(() => {
    api.container(props.id).then(setD, (e) => setError(errText(e)));
  });

  const row = (label: string, value: unknown) =>
    value === undefined || value === null || value === "" ? null : (
      <div class="ctr-kv">
        <span class="muted">{label}</span>
        <span>{String(value)}</span>
      </div>
    );
  const userLabels = () => Object.entries(d()?.labels ?? {}).filter(([k]) => !k.startsWith("com.docker.compose.") && !k.startsWith("org.opencontainers.") && k !== "desktop-ultra.created");

  return (
    <div class="ctr-details">
      <Show when={error()}>
        <p class="ctr-logs-err">{error()}</p>
      </Show>
      <Show
        when={d()}
        fallback={
          <Show when={!error()}>
            <p class="muted">Loading…</p>
          </Show>
        }
      >
        {(c) => (
          <>
            <section>
              <h4>General</h4>
              {row("ID", shortId(c().id))}
              {row("Image", `${c().image} (${shortId(c().imageId)})`)}
              {row("Created", formatDate(c().created))}
              {row(c().state === "running" ? "Started" : "Last started", c().startedAt ? formatDate(c().startedAt) : "")}
              {row("Stopped", c().state !== "running" && c().finishedAt ? `${formatDate(c().finishedAt)} · exit code ${c().exitCode}` : "")}
              {row("Error", c().error)}
              {row("Health", c().health)}
              {row("Restart policy", c().restartPolicy || "no")}
              {row("Restarts", c().restartCount || "")}
              {row("Command", [...(c().entrypoint ?? []), ...(c().cmd ?? [])].join(" "))}
              {row("Working directory", c().workingDir)}
              {row("User", c().user)}
            </section>
            <Show when={c().mounts.length}>
              <section>
                <h4>Storage</h4>
                <For each={c().mounts}>
                  {(m) => (
                    <div class="ctr-kv">
                      <span class="muted">{m.type === "volume" ? `Volume ${m.name && m.name.length > 20 ? shortId(m.name) : (m.name ?? "")}` : m.type === "bind" ? "Folder" : m.type}</span>
                      <span>
                        <Show when={m.type === "bind"} fallback={<code>{m.destination}</code>}>
                          <button class="link-btn" title="Open in Files" onClick={() => launch("files", { path: m.source })}>
                            {m.source}
                          </button>{" "}
                          → <code>{m.destination}</code>
                        </Show>
                        {m.readOnly ? " (read-only)" : ""}
                      </span>
                    </div>
                  )}
                </For>
              </section>
            </Show>
            <Show when={c().networks.length}>
              <section>
                <h4>Networks</h4>
                <For each={c().networks}>{(n) => row(n.name, n.ip || "—")}</For>
              </section>
            </Show>
            <Show when={(c().env ?? []).length}>
              <section>
                <h4>
                  Environment
                  <button class="link-btn ctr-env-toggle" onClick={() => setShowEnv(!showEnv())}>
                    {showEnv() ? "Hide Values" : "Show Values"}
                  </button>
                </h4>
                <For each={c().env ?? []}>
                  {(e) => (
                    <div class="ctr-kv">
                      <span class="muted">{e.split("=")[0]}</span>
                      <code class="ctr-env">{showEnv() ? e.split("=").slice(1).join("=") : "••••••"}</code>
                    </div>
                  )}
                </For>
              </section>
            </Show>
            <Show when={userLabels().length}>
              <section>
                <h4>Labels</h4>
                <For each={userLabels()}>{([k, v]) => row(k, v)}</For>
              </section>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

const JOB_TITLES: Record<string, [string, string, string]> = {
  // running, done, failed
  up: ["Deploying", "Deployed", "Deploy failed"],
  down: ["Removing containers", "Containers removed", "Couldn't remove the containers"],
  pull: ["Pulling images", "Images pulled", "Couldn't pull the images"],
  restart: ["Restarting", "Restarted", "Couldn't restart"],
  stop: ["Stopping", "Stopped", "Couldn't stop"],
};

function ProjectView(props: { ctx: Ctx; name: string; project?: Project; containers: Container[]; onChanged: () => void; onForget: () => void }) {
  const [tab, setTab] = createSignal<"containers" | "file">("containers");
  const [job, setJob] = createSignal<ComposeJob | null>(null);
  const [jobLines, setJobLines] = createSignal<string[]>([]);
  const [showOutput, setShowOutput] = createSignal(false);
  const [dismissed, setDismissed] = createSignal(false);

  const spec = (): ComposeProject | null => (props.project?.dir ? { name: props.name, dir: props.project.dir, file: props.project.file } : null);
  const fileName = () => (props.project?.file ? baseName(props.project.file) : "compose.yaml");

  let since = 0;
  let startedAt = 0;
  let acc: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wasRunning = false;
  let alive = true;

  async function poll(): Promise<void> {
    clearTimeout(timer);
    let j: ComposeJob | null = null;
    try {
      j = (await api.composeJob(props.name, since)).job;
    } catch {
      return;
    }
    if (!alive) return;
    if (!j) {
      setJob(null);
      return;
    }
    if (j.started !== startedAt) {
      // another run: its output from the start
      startedAt = j.started;
      acc = [];
      if (j.since !== 0) {
        since = 0;
        return poll();
      }
    }
    acc = [...acc, ...j.lines].slice(-4000);
    since = j.since + j.lines.length;
    setJobLines(acc);
    setJob(j);
    if (j.running) {
      wasRunning = true;
      timer = setTimeout(poll, 1000);
    } else if (wasRunning) {
      wasRunning = false;
      const t = JOB_TITLES[j.action] ?? ["", "Done", "Failed"];
      if (j.success) toast(`${props.name}: ${t[1]}.`);
      else {
        toast(`${props.name}: ${t[2]}.`, "error");
        setShowOutput(true);
      }
      props.onChanged();
    }
  }

  onSettled(() => {
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  });

  async function run(action: "up" | "down" | "pull" | "restart" | "stop") {
    const p = spec();
    if (!p) return;
    if (action === "down") {
      const ok = await confirmAction(
        `Remove the containers of ${props.name}?`,
        "They're stopped and removed (docker compose down). Volumes and images are kept: Deploy creates the containers again.",
        "Remove",
        true,
      );
      if (!ok) return;
    }
    try {
      const j = await withAdmin(() => api.composeAction(p, action));
      if (!j) return;
      setDismissed(false);
      setShowOutput(false);
      startedAt = 0;
      since = 0;
      wasRunning = true;
      setJob(j);
      setJobLines([]);
      poll();
    } catch (e) {
      toastError(e);
    }
  }

  /** a project without its folder (its containers only): the Engine API */
  async function apiAction(action: "start" | "stop" | "restart" | "remove") {
    try {
      await withAdmin(() => api.projectAction(props.name, action));
      props.onChanged();
    } catch (e) {
      toastError(e);
    }
  }

  const up = () => props.containers.filter(isUp).length;
  const running = () => !!job()?.running;
  const jobShown = () => !!job() && !dismissed() && (job()!.running || Date.now() - (job()!.finished ?? 0) < 15 * 60_000);
  const jobTitle = () => {
    const j = job()!;
    return (JOB_TITLES[j.action] ?? ["Working", "Done", "Failed"])[j.running ? 0 : j.success ? 1 : 2];
  };

  const more = (): MenuItem[] => [
    ...(spec()
      ? ([
          { label: "Restart", disabled: running() || !up(), action: () => run("restart") },
          { label: "Pull Images", disabled: running(), action: () => run("pull") },
          "separator",
          { label: "Open Folder in Files", action: () => launch("files", { path: props.project!.dir }) },
          "separator",
          { label: "Remove Containers…", disabled: running() || !props.containers.length, action: () => run("down") },
        ] as MenuItem[])
      : ([
          { label: "Restart", disabled: !up(), action: () => apiAction("restart") },
          "separator",
          { label: "Remove Containers…", disabled: !props.containers.length, action: () => apiAction("remove") },
        ] as MenuItem[])),
    ...(props.project?.saved && !props.containers.length ? (["separator", { label: "Remove from List", action: props.onForget }] as MenuItem[]) : []),
  ];

  return (
    <>
      <Toolbar
        icon={<IconStack size={22} />}
        title={props.name}
        subtitle={
          <>
            {props.containers.length ? `${up()}/${props.containers.length} running` : "Not deployed"}
            {props.project?.dir ? ` · ${props.project.dir}` : " · folder unknown"}
          </>
        }
      >
        <div class="segmented segmented-text">
          <button class={{ on: tab() === "containers" }} onClick={() => setTab("containers")}>
            Containers
          </button>
          <button class={{ on: tab() === "file" }} disabled={!spec()} onClick={() => setTab("file")}>
            {fileName()}
          </button>
        </div>
        <Show
          when={spec()}
          fallback={
            <Show
              when={up()}
              fallback={
                <button class="btn btn-small btn-primary" disabled={!props.containers.length} onClick={() => apiAction("start")}>
                  <IconPlay size={11} /> Start
                </button>
              }
            >
              <button class="btn btn-small" onClick={() => apiAction("stop")}>
                <IconStop size={10} /> Stop
              </button>
            </Show>
          }
        >
          <Show when={up()}>
            <button class="btn btn-small" disabled={running()} onClick={() => run("stop")}>
              <IconStop size={10} /> Stop
            </button>
          </Show>
          <button class="btn btn-small btn-primary" disabled={running()} onClick={() => run("up")} title="Create or update the containers from the compose file, and start them (docker compose up)">
            <IconPlay size={11} /> Deploy
          </button>
        </Show>
        <button class="icon-btn" title="More" onClick={(e) => openMenuAt(e.currentTarget, more())}>
          ⋯
        </button>
      </Toolbar>

      <Show when={jobShown()}>
        <div class={["ctr-job", { failed: !job()!.running && !job()!.success }]}>
          <div class="ctr-job-head">
            <Show when={job()!.running} fallback={<span class={["ctr-dot", job()!.success ? "ok" : "err"]} />}>
              <span class="ctr-spinner" />
            </Show>
            <strong>{jobTitle()}</strong>
            <span class="muted ctr-job-last">{job()!.running ? (jobLines().at(-1) ?? "") : job()!.success ? "" : `exit code ${job()!.exitCode}`}</span>
            <span class="toolbar-spacer" />
            <button class="link-btn" onClick={() => setShowOutput(!showOutput())}>
              {showOutput() ? "Hide Output" : "Show Output"}
            </button>
            <Show when={!job()!.running}>
              <button class="icon-btn" title="Dismiss" onClick={() => setDismissed(true)}>
                ✕
              </button>
            </Show>
          </div>
          <Show when={showOutput()}>
            <pre class="ctr-job-out">{jobLines().join("\n") || "No output yet."}</pre>
          </Show>
        </div>
      </Show>

      <Show when={!spec() && props.project}>
        <div class="banner ctr-banner">
          <IconWarning size={15} />
          <span>Docker doesn't say where this project's compose file is: you can start and stop its containers, not deploy or edit it.</span>
        </div>
      </Show>

      <Show
        when={tab() === "file" ? spec() : null}
        fallback={<ContainerList ctx={props.ctx} containers={props.containers} empty={spec() ? "Not deployed yet: Deploy creates and starts its containers." : "No container."} />}
      >
        {(p) => <ComposeEditor project={p()} onDeploy={() => run("up")} deploying={running()} />}
      </Show>
    </>
  );
}

function ComposeEditor(props: { project: ComposeProject; deploying: boolean; onDeploy: () => void }) {
  const file = () => {
    const f = props.project.file || "compose.yaml";
    return f.startsWith("/") ? f : `${props.project.dir}/${f}`;
  };
  const [text, setText] = createSignal("");
  const [savedText, setSavedText] = createSignal("");
  const [loaded, setLoaded] = createSignal(false);
  const [error, setError] = createSignal("");
  const [problem, setProblem] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  // what docker compose says of the text as it is typed
  const [check, setCheck] = createSignal<{ state: "checking" | "ok" | "warn" | "bad"; msg: string; line: number | null; text: string }>({ state: "checking", msg: "", line: null, text: "" });
  let area: HTMLTextAreaElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  // version of the file on disk that savedText matches
  let version = "";

  async function validate(content: string) {
    const n = ++seq;
    try {
      const v = await api.composeValidate(props.project, content);
      if (n !== seq) return;
      if (v.ok) setCheck({ state: v.warnings ? "warn" : "ok", msg: v.warnings ? cleanError(v.warnings.split("\n")[0]) : "", line: null, text: content });
      else {
        const msg = v.error || "docker compose doesn't accept this file.";
        setCheck({ state: "bad", msg: cleanError(msg), line: errorLine(msg, content), text: content });
      }
    } catch (e) {
      if (n === seq) setCheck({ state: "warn", msg: `Couldn't check the file: ${errText(e)}`, line: null, text: content });
    }
  }
  const edited = (v: string) => {
    setText(v);
    setProblem("");
    clearTimeout(timer);
    setCheck((c) => ({ ...c, state: "checking" }));
    timer = setTimeout(() => validate(v), 500);
  };

  onSettled(() => {
    api.readVersion(file()).then(
      ({ text: t, version: v }) => {
        version = v;
        setText(t);
        setSavedText(t);
        setLoaded(true);
        validate(t);
      },
      (e) => setError(`Couldn't open ${file()}: ${errText(e)}`),
    );
    return () => clearTimeout(timer);
  });

  const dirty = () => text() !== savedText();

  /** go to a line: the caret at its start, scrolled into view */
  function goTo(line: number) {
    if (!area) return;
    const lines = text().split("\n");
    const at = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
    area.focus();
    area.setSelectionRange(at, at + (lines[line - 1]?.length ?? 0));
    const lh = parseFloat(getComputedStyle(area).lineHeight) || 20;
    const scroller = area.closest(".code-scroll");
    if (scroller) scroller.scrollTop = Math.max(0, (line - 4) * lh);
  }

  /** check with docker compose config, then write */
  async function save(deploy: boolean) {
    const content = text();
    setBusy(true);
    setProblem("");
    try {
      clearTimeout(timer);
      const c = check();
      if (c.text !== content || c.state === "checking") await validate(content);
      if (check().state === "bad") {
        const l = check().line;
        if (l) goTo(l);
        return;
      }
      if (content !== savedText()) {
        let expect: string | undefined = version;
        for (;;) {
          try {
            version = (await api.writeVersion(file(), content, expect)).version;
            break;
          } catch (e) {
            if (!(e instanceof ApiError && e.status === 412)) throw e;
            if (!(await confirmOverwrite(file(), e.code))) return;
            expect = undefined;
          }
        }
        setSavedText(content);
        toast(`Saved ${baseName(file())}.`);
      }
      if (deploy) props.onDeploy();
    } catch (e) {
      setProblem(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="ctr-editor">
      <Show when={error()}>
        <div class="placeholder">{error()}</div>
      </Show>
      <Show when={loaded()}>
        <div class="ctr-editor-bar">
          <code class="muted">{file()}</code>
          <span class="toolbar-spacer" />
          <Show when={dirty()}>
            <span class="muted ctr-editor-state">Edited</span>
            <button class="btn btn-small" disabled={busy()} onClick={() => edited(savedText())}>
              Revert
            </button>
          </Show>
          <button class="btn btn-small" disabled={busy() || !dirty() || check().state === "bad"} onClick={() => save(false)}>
            Save
          </button>
          <button class="btn btn-small btn-primary" disabled={busy() || props.deploying || check().state === "bad"} onClick={() => save(true)}>
            {dirty() ? "Save & Deploy" : "Deploy"}
          </button>
        </div>
        <Show when={problem()}>
          <pre class="ctr-editor-problem">{problem()}</pre>
        </Show>
        <CodeArea
          value={text()}
          label={baseName(file())}
          highlight={highlightYaml}
          badLine={check().state === "bad" ? check().line : null}
          ref={(el) => (area = el)}
          onInput={edited}
          onKeyDown={(e) => {
            const t = e.currentTarget;
            if ((e.ctrlKey || e.metaKey) && e.key === "s") {
              e.preventDefault();
              if (dirty() && !busy()) save(false);
            } else if (e.key === "Tab" && !e.shiftKey) {
              // YAML: two spaces, never a tab
              e.preventDefault();
              t.setRangeText("  ", t.selectionStart, t.selectionEnd, "end");
              edited(t.value);
            } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey && t.selectionStart === t.selectionEnd) {
              // keep the indent; one more level after "key:", the dash's column after "- "
              const before = t.value.slice(0, t.selectionStart);
              const line = before.slice(before.lastIndexOf("\n") + 1);
              let indent = line.match(/^\s*/)![0];
              if (/:\s*$/.test(line)) indent += "  ";
              else if (/^\s*- /.test(line) && line.trim() !== "-") indent = line.match(/^\s*- /)![0].replace("-", " ");
              e.preventDefault();
              t.setRangeText("\n" + indent, t.selectionStart, t.selectionEnd, "end");
              edited(t.value);
            }
          }}
        />
        <div class={["ctr-editor-status", check().state]}>
          <Show when={check().state === "checking"}>
            <span class="ctr-spinner small" />
            <span>Checking…</span>
          </Show>
          <Show when={check().state === "ok"}>
            <IconCheck size={14} />
            <span>docker compose accepts this file.</span>
          </Show>
          <Show when={check().state === "warn" || check().state === "bad"}>
            <IconWarning size={14} />
            <Show when={check().line} fallback={<span class="ctr-editor-msg">{check().msg}</span>}>
              {(l) => (
                <button class="link-btn ctr-editor-msg" title="Go to the line" onClick={() => goTo(l())}>
                  Line {l()}: {check().msg}
                </button>
              )}
            </Show>
          </Show>
          <span class="toolbar-spacer" />
          <span class="muted">YAML · spaces</span>
        </div>
      </Show>
    </div>
  );
}

const NEW_PROJECT = `services:
  web:
    image: nginx:alpine
    ports:
      - "8081:80"
    volumes:
      - ./site:/usr/share/nginx/html:ro
    restart: unless-stopped
`;

function NewProjectSheet(props: { taken: (name: string) => boolean; onCancel: () => void; onCreated: (p: ComposeProject) => void }) {
  const [name, setName] = createSignal("");
  const [folder, setFolder] = createSignal("");
  const [folderEdited, setFolderEdited] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");

  const dir = () => (folderEdited() ? folder() : `${homeDir()}/compose/${name() || "…"}`);
  const problem = () =>
    !name() ? "" : !PROJECT_NAME.test(name()) ? "Lowercase letters, digits, - and _ (starting with a letter or digit)." : props.taken(name()) ? "There's already a project with this name." : "";

  async function create() {
    const d = dir().replace(/\/+$/, "");
    setBusy(true);
    setError("");
    try {
      try {
        await api.mkdir(d, { parents: true });
      } catch (e) {
        // it may be there already: fine if it is a folder
        const st = await api.stat(d).catch(() => null);
        if (!st?.dir) throw e;
      }
      const file = `${d}/compose.yaml`;
      const exists = await api.stat(file).then(
        () => true,
        () => false,
      );
      if (exists) {
        const ok = await confirmAction(`${file} already exists`, "Use it for this project as it is? Nothing is overwritten.", "Use It");
        if (!ok) return;
      } else {
        await api.write(file, NEW_PROJECT, "create");
        await api.mkdir(`${d}/site`, { parents: true }).catch(() => {});
        await api
          .write(`${d}/site/index.html`, `<!doctype html>\n<title>${name()}</title>\n<h1>${name()} works</h1>\n<p>Edit site/index.html in the project's folder.</p>\n`, "create")
          .catch(() => {});
      }
      props.onCreated({ name: name(), dir: d, file });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="New Compose Project" confirm="Create Project" busy={busy()} disabled={!name() || !!problem() || !dir()} error={error() || problem()} onCancel={props.onCancel} onSubmit={create}>
      <Field label="Name" hint="Compose labels the project's containers with it: web-1 becomes name-web-1.">
        <TextInput value={name()} onInput={(v) => setName(v.trim())} placeholder="my-site" autofocus mono />
      </Field>
      <Field label="Folder" hint="It gets a compose.yaml running nginx on port 8081, and a site folder it serves: edit both as you like.">
        <div class="ctr-folder">
          <TextInput
            value={dir()}
            onInput={(v) => {
              setFolderEdited(true);
              setFolder(v);
            }}
            mono
          />
          <button
            type="button"
            class="btn btn-small"
            onClick={async () => {
              const f = await pickFolder({ title: "Choose the Project's Folder", directory: homeDir() });
              if (f) {
                setFolderEdited(true);
                setFolder(name() && baseName(f) !== name() ? `${f}/${name()}` : f);
              }
            }}
          >
            Choose…
          </button>
        </div>
      </Field>
    </Sheet>
  );
}

// each row keeps its id: typing in it must not make a new row (and lose the focus)
let rowSeq = 0;
interface PortRow {
  id: number;
  host: string;
  container: string;
  proto: "tcp" | "udp";
}
interface MountRow {
  id: number;
  source: string;
  target: string;
  readOnly: boolean;
}

function RunSheet(props: { onCancel: () => void; onDone: (name: string, warning?: string) => void }) {
  const [image, setImage] = createSignal("");
  const [name, setName] = createSignal("");
  const [ports, setPorts] = createSignal<PortRow[]>([{ id: ++rowSeq, host: "", container: "", proto: "tcp" }]);
  const [mounts, setMounts] = createSignal<MountRow[]>([]);
  const [env, setEnv] = createSignal("");
  const [restart, setRestart] = createSignal<NonNullable<RunSpec["restart"]>>("unless-stopped");
  const [busy, setBusy] = createSignal("");
  const [error, setError] = createSignal("");
  const [images, setImages] = createSignal<string[]>([]);

  onSettled(() => {
    api.images().then(
      (r) => setImages(r.images.flatMap((i) => i.tags).sort()),
      () => {},
    );
  });

  function spec(): RunSpec | string {
    const out: RunSpec = { image: image().trim(), restart: restart() };
    if (name().trim()) out.name = name().trim();
    out.ports = [];
    for (const p of ports()) {
      if (!p.host && !p.container) continue;
      const h = Number(p.host || p.container);
      const c = Number(p.container || p.host);
      if (!Number.isInteger(h) || !Number.isInteger(c) || h < 1 || h > 65535 || c < 1 || c > 65535) return "Ports are numbers from 1 to 65535.";
      out.ports.push({ host: h, container: c, proto: p.proto });
    }
    out.mounts = [];
    for (const m of mounts()) {
      if (!m.source && !m.target) continue;
      if (!m.source.trim() || !m.target.trim().startsWith("/")) return "Storage needs a folder or a volume name, and an absolute path in the container (/data).";
      out.mounts.push({ source: m.source.trim(), target: m.target.trim(), readOnly: m.readOnly });
    }
    out.env = env()
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    for (const e of out.env) if (!/^[A-Za-z_][A-Za-z0-9_.]*=/.test(e)) return `“${e}”: write variables as NAME=value, one per line.`;
    return out;
  }

  /** pull the image, then come back */
  async function pull(ref: string) {
    setBusy(`Pulling ${ref}…`);
    await withAdmin(() => api.pullImage(ref));
    for (;;) {
      await new Promise((r) => setTimeout(r, 1500));
      const p = (await api.pulls()).pulls.filter((x) => x.image === ref).at(-1);
      if (!p || p.running) continue;
      if (p.error) throw new Error(`Couldn't pull ${ref}: ${p.error}`);
      return;
    }
  }

  async function submit() {
    const s = spec();
    if (typeof s === "string") {
      setError(s);
      return;
    }
    setError("");
    try {
      setBusy("Starting…");
      let r: { id: string; warning?: string } | undefined;
      try {
        r = await withAdmin(() => api.runContainer(s));
      } catch (e) {
        if (!(e instanceof ApiError && e.code === "no_image")) throw e;
        await pull(s.image);
        setBusy("Starting…");
        r = await withAdmin(() => api.runContainer(s));
      }
      if (!r) return;
      props.onDone(s.name || s.image, r.warning);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy("");
    }
  }

  const setPort = (id: number, k: "host" | "container" | "proto", v: string) => setPorts((l) => l.map((p) => (p.id === id ? { ...p, [k]: v } : p)));
  const setMount = (id: number, k: "source" | "target" | "readOnly", v: string | boolean) => setMounts((l) => l.map((m) => (m.id === id ? { ...m, [k]: v } : m)));

  return (
    <Sheet title="Run a Container" confirm={busy() || "Run"} busy={!!busy()} disabled={!image().trim()} error={error()} wide onCancel={props.onCancel} onSubmit={submit}>
      <div class="ctr-run">
        <div class="ctr-run-row">
          <Field label="Image" hint="From Docker Hub or another registry; pulled first when it isn't here.">
            <input
              class="input mono"
              list="ctr-run-images"
              value={image()}
              placeholder="nginx:alpine"
              spellcheck={false}
              autocomplete="off"
              data-bwignore="true"
              data-1p-ignore="true"
              data-lpignore="true"
              ref={(el) => queueMicrotask(() => el.focus())}
              onInput={(e) => setImage(e.currentTarget.value)}
            />
            <datalist id="ctr-run-images">
              <For each={images()}>{(t) => <option value={t} />}</For>
            </datalist>
          </Field>
          <Field label="Name" hint="Optional: Docker picks one otherwise.">
            <TextInput value={name()} onInput={setName} placeholder="my-container" mono />
          </Field>
        </div>

        <div class="ctr-run-section">
          <div class="ctr-run-head">
            <span>Ports</span>
            <button type="button" class="link-btn" onClick={() => setPorts((l) => [...l, { id: ++rowSeq, host: "", container: "", proto: "tcp" }])}>
              Add Port
            </button>
          </div>
          <For each={ports()} keyed={(p) => p.id}>
            {(p) => (
              <div class="ctr-run-line">
                <input class="input mono ctr-run-port" inputmode="numeric" placeholder="8080" value={p().host} onInput={(e) => setPort(p().id, "host", e.currentTarget.value.trim())} aria-label="Port on this server" />
                <span class="muted">→</span>
                <input class="input mono ctr-run-port" inputmode="numeric" placeholder="80" value={p().container} onInput={(e) => setPort(p().id, "container", e.currentTarget.value.trim())} aria-label="Port in the container" />
                <select class="select select-small" value={p().proto} onChange={(e) => setPort(p().id, "proto", e.currentTarget.value)}>
                  <option value="tcp">TCP</option>
                  <option value="udp">UDP</option>
                </select>
                <span class="muted ctr-run-note">this server → the container</span>
                <button type="button" class="icon-btn" title="Remove" onClick={() => setPorts((l) => l.filter((x) => x.id !== p().id))}>
                  ✕
                </button>
              </div>
            )}
          </For>
        </div>

        <div class="ctr-run-section">
          <div class="ctr-run-head">
            <span>Storage</span>
            <button type="button" class="link-btn" onClick={() => setMounts((l) => [...l, { id: ++rowSeq, source: "", target: "", readOnly: false }])}>
              Add Folder or Volume
            </button>
          </div>
          <Show when={!mounts().length}>
            <p class="muted ctr-run-empty">Without storage, what the container writes is lost when it is removed.</p>
          </Show>
          <For each={mounts()} keyed={(m) => m.id}>
            {(m) => (
              <div class="ctr-run-line">
                <input class="input mono ctr-run-src" placeholder="/srv/data or a volume name" value={m().source} onInput={(e) => setMount(m().id, "source", e.currentTarget.value)} aria-label="Folder on this server, or volume" />
                <button
                  type="button"
                  class="btn btn-small"
                  onClick={async () => {
                    const f = await pickFolder({ title: "Choose a Folder", directory: homeDir() });
                    if (f) setMount(m().id, "source", f);
                  }}
                >
                  Choose…
                </button>
                <span class="muted">→</span>
                <input class="input mono ctr-run-src" placeholder="/data" value={m().target} onInput={(e) => setMount(m().id, "target", e.currentTarget.value)} aria-label="Path in the container" />
                <label class="acct-check">
                  <input type="checkbox" checked={m().readOnly} onChange={(e) => setMount(m().id, "readOnly", e.currentTarget.checked)} /> Read-only
                </label>
                <button type="button" class="icon-btn" title="Remove" onClick={() => setMounts((l) => l.filter((x) => x.id !== m().id))}>
                  ✕
                </button>
              </div>
            )}
          </For>
        </div>

        <div class="ctr-run-row">
          <Field label="Environment" hint="One per line: NAME=value.">
            <textarea class="input mono ctr-run-env" rows={3} spellcheck={false} placeholder="TZ=Europe/Paris" value={env()} onInput={(e) => setEnv(e.currentTarget.value)} />
          </Field>
          <Field label="Restart" hint="When the container stops, or the server starts.">
            <select class="select" value={restart()} onChange={(e) => setRestart(e.currentTarget.value as NonNullable<RunSpec["restart"]>)}>
              <option value="unless-stopped">Unless stopped by hand</option>
              <option value="always">Always</option>
              <option value="on-failure">When it fails</option>
              <option value="no">Never</option>
            </select>
          </Field>
        </div>
      </div>
    </Sheet>
  );
}

function ImagesView(props: { onError: (e: unknown) => void; onRun: () => void }) {
  const [list, setList] = createSignal<DockerImage[] | null>(null);
  const [pulls, setPulls] = createSignal<ImagePull[]>([]);
  const [query, setQuery] = createSignal("");
  let pullTimer: ReturnType<typeof setTimeout> | undefined;
  const seenDone = new Set<string>();

  async function load() {
    try {
      setList((await api.images()).images);
    } catch (e) {
      props.onError(e);
    }
  }
  async function watchPulls() {
    clearTimeout(pullTimer);
    try {
      const ps = (await api.pulls()).pulls;
      setPulls(ps);
      for (const p of ps) {
        const key = p.image + p.started;
        if (!p.running && !seenDone.has(key)) {
          seenDone.add(key);
          if (p.finished && Date.now() - p.finished < 15000) {
            if (p.error) toast(`Couldn't pull ${p.image}: ${p.error}`, "error");
            else toast(`Pulled ${p.image}.`);
            load();
          }
        }
      }
      if (ps.some((p) => p.running)) pullTimer = setTimeout(watchPulls, 1500);
    } catch {
      /* the list says what's wrong */
    }
  }

  onSettled(() => {
    load();
    // what finished before this view opened isn't news
    api.pulls().then(
      (r) => {
        for (const p of r.pulls) if (!p.running) seenDone.add(p.image + p.started);
        watchPulls();
      },
      () => {},
    );
    return () => clearTimeout(pullTimer);
  });

  async function pull() {
    const image = await askText("Pull an Image", "", { message: "From Docker Hub or another registry: nginx, nginx:alpine, ghcr.io/owner/app:tag…", confirm: "Pull" });
    if (!image?.trim()) return;
    try {
      const p = await withAdmin(() => api.pullImage(image.trim()));
      if (p) watchPulls();
    } catch (e) {
      toastError(e);
    }
  }

  async function remove(im: DockerImage) {
    const name = im.tags[0] ?? shortId(im.id);
    const ok = await confirmAction(
      `Remove ${name}?`,
      im.containers ? `${plural(im.containers, "container")} ${im.containers === 1 ? "uses" : "use"} it: remove ${im.containers === 1 ? "it" : "them"} first.` : "It can be pulled again later.",
      "Remove",
      true,
    );
    if (!ok) return;
    try {
      await withAdmin(() => api.removeImage(im.id, im.tags.length > 1));
      load();
    } catch (e) {
      toastError(e);
    }
  }

  async function prune() {
    const ok = await confirmAction("Remove unused images?", "Every image no container uses (running or stopped) is removed. They can be pulled again later.", "Remove", true);
    if (!ok) return;
    try {
      const r = await withAdmin(() => api.dockerPrune("images", true));
      if (r) toast(r.removed ? `Removed ${plural(r.removed, "image layer")}, ${formatSize(r.space)} freed.` : "No unused image.");
      load();
    } catch (e) {
      toastError(e);
    }
  }

  const shown = () => {
    const q = query().trim().toLowerCase();
    return (list() ?? []).filter((im) => !q || im.tags.some((t) => t.toLowerCase().includes(q)) || im.id.includes(q));
  };
  const total = () => (list() ?? []).reduce((n, im) => n + im.size, 0);

  return (
    <>
      <Toolbar title="Images" subtitle={list() ? `${plural((list() ?? []).length, "image")} · ${formatSize(total())}` : "Loading…"}>
        <button class="btn btn-small" onClick={prune}>
          Remove Unused…
        </button>
        <button class="btn btn-small" onClick={props.onRun}>
          Run Container…
        </button>
        <button class="btn btn-small btn-primary" onClick={pull}>
          <IconPlus size={12} /> Pull Image…
        </button>
        <SearchField value={query()} onInput={setQuery} placeholder="Search images" />
      </Toolbar>
      <div class="ctr-list">
        <For each={pulls().filter((p) => p.running)}>
          {(p) => (
            <div class="ctr-pull">
              <span class="ctr-spinner" />
              Pulling <strong>{p.image}</strong>…
            </div>
          )}
        </For>
        <Show when={list()} fallback={<div class="placeholder">Loading…</div>}>
          <Show when={shown().length} fallback={<div class="placeholder">{(list() ?? []).length ? "No image matches." : "No image yet."}</div>}>
            <div class="upd-rows">
              <For each={shown()} keyed={(im) => im.id}>
                {(im) => (
                  <div class="ctr-row ctr-img">
                    <span class="ctr-name">
                      <strong>{im().tags[0] ?? "<untagged>"}</strong>
                      <span class="muted ctr-image">
                        {shortId(im().id)}
                        {im().tags.length > 1 ? ` · also ${im().tags.slice(1).join(", ")}` : ""}
                      </span>
                    </span>
                    <span class="ctr-num">{formatSize(im().size)}</span>
                    <span class="ctr-status muted">{formatDate(im().created)}</span>
                    <span class={["ctr-use", { muted: !im().containers }]}>{im().containers ? plural(im().containers, "container") : "Unused"}</span>
                    <span class="ctr-acts">
                      <button class="link-btn link-danger" onClick={() => remove(im())}>
                        Remove
                      </button>
                    </span>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </div>
    </>
  );
}

function VolumesView(props: { onError: (e: unknown) => void }) {
  const [list, setList] = createSignal<DockerVolume[] | null>(null);
  const [query, setQuery] = createSignal("");

  async function load() {
    try {
      setList((await api.volumes()).volumes);
    } catch (e) {
      props.onError(e);
    }
  }
  onSettled(() => {
    load();
  });

  async function remove(v: DockerVolume) {
    const ok = await confirmAction(`Remove the volume ${v.anonymous ? shortId(v.name) : v.name}?`, "Its data is deleted for good.", "Remove", true);
    if (!ok) return;
    try {
      await withAdmin(() => api.removeVolume(v.name));
      load();
    } catch (e) {
      toastError(e);
    }
  }

  async function prune() {
    const ok = await confirmAction("Remove unused volumes?", "Every volume no container uses (running or stopped) is deleted, with its data, for good.", "Remove", true);
    if (!ok) return;
    try {
      const r = await withAdmin(() => api.dockerPrune("volumes", true));
      if (r) toast(r.removed ? `Removed ${plural(r.removed, "volume")}, ${formatSize(r.space)} freed.` : "No unused volume.");
      load();
    } catch (e) {
      toastError(e);
    }
  }

  const shown = () => {
    const q = query().trim().toLowerCase();
    return (list() ?? []).filter((v) => !q || v.name.toLowerCase().includes(q) || (v.project ?? "").toLowerCase().includes(q));
  };

  return (
    <>
      <Toolbar title="Volumes" subtitle={list() ? plural((list() ?? []).length, "volume") : "Measuring volumes…"}>
        <button class="btn btn-small" onClick={prune}>
          Remove Unused…
        </button>
        <SearchField value={query()} onInput={setQuery} placeholder="Search volumes" />
      </Toolbar>
      <div class="ctr-list">
        <Show when={list()} fallback={<div class="placeholder">Measuring volumes…</div>}>
          <Show when={shown().length} fallback={<div class="placeholder">{(list() ?? []).length ? "No volume matches." : "No volume yet."}</div>}>
            <div class="upd-rows">
              <For each={shown()} keyed={(v) => v.name}>
                {(v) => (
                  <div class="ctr-row ctr-img">
                    <span class="ctr-name">
                      <strong>{v().anonymous ? `Anonymous ${shortId(v().name)}` : v().name}</strong>
                      <span class="muted ctr-image" title={v().mountpoint}>
                        {v().project ? `Compose ${v().project} · ` : ""}
                        {v().mountpoint}
                      </span>
                    </span>
                    <span class="ctr-num">{v().size >= 0 ? formatSize(v().size) : "—"}</span>
                    <span class={["ctr-use", { muted: !v().containers }]}>{v().containers ? plural(v().containers, "container") : "Unused"}</span>
                    <span class="ctr-acts">
                      <button class="link-btn link-danger" onClick={() => remove(v())}>
                        Remove
                      </button>
                    </span>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </div>
    </>
  );
}
