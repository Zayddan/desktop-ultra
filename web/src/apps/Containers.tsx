// Containers: what Docker runs on this server. Containers with live CPU and
// memory, their logs, a shell inside them; Compose projects (create, edit
// their compose.yaml, deploy); new containers from an image; images and
// volumes. Docker's socket is root-equivalent: when this account may not use
// it (the docker group), the server goes through administrative access.
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import {
  api,
  ApiError,
  baseName,
  dirName,
  formatDate,
  formatMemory,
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
  type ImageUpdates,
  type ComposeAction,
  type LogLine,
  type RunSpec,
} from "../api";
import { ensureAdmin, requestAdmin, withAdmin } from "../admin";
import { homeDir } from "../state";
import { Field, Sheet, TextInput, errText } from "../ui/form";
import { ContainersAppIcon, IconBox, IconCheck, IconChevronDown, IconCylinder, IconLayers, IconLock, IconPlay, IconPlus, IconPorts, IconStack, IconStop, IconWarning } from "../ui/icons";
import { SearchField } from "../ui/searchfield";
import { rowKeys } from "../ui/focus";
import { askText, confirmAction, openMenu, openMenuAt, toast, toastError, type MenuItem } from "../ui/overlays";
import { pickFile, pickFolder } from "../ui/filepicker";
import { Sidebar, SideItem, SideTitle, Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";
import { CodeArea } from "../ui/codearea";
import { cleanError, errorLine, highlightEnv, highlightYaml } from "../ui/yaml";
import { launch } from "./registry";
import { NetworksView } from "./ContainerNetworks";
import { dockerStatus } from "./ctrstatus";
import { timeFormat } from "../clock";
import { closeJob, DONE_FOR, jobClosed } from "../closedjobs";
import { composeFile, envFile, forgetFiles } from "./projectfiles";
import { provideState, type WinState } from "../wm/store";
import { hasText, locale, t, tAround } from "../i18n";

type View = { kind: "containers" } | { kind: "images" } | { kind: "volumes" } | { kind: "networks" } | { kind: "project"; name: string };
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
const PROJECT_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

function dot(c: { state: string; health?: string }) {
  if (c.health === "unhealthy" || c.state === "dead") return "err";
  if (c.state === "running") return c.health === "starting" ? "warn" : "ok";
  if (c.state === "paused" || c.state === "restarting") return "warn";
  return "off";
}

const statusText = (c: Container) => dockerStatus(c.status);
const healthText = (h: string) => (hasText(`ctr.healthState.${h}`) ? t(`ctr.healthState.${h}`) : h);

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
  /** a newer image is in the registry, or pulled and not running yet */
  hasUpdate: (id: string) => boolean;
  /** pull its image and make it again; its new id, once done */
  update: (c: Container) => Promise<string | undefined>;
  updating: (id: string) => boolean;
  /** make it again from the image it ran before; its new id, once done */
  rollback: (c: Container, previous: NonNullable<ContainerDetails["previous"]>) => Promise<string | undefined>;
}

export default function Containers(props: { win: WinState }) {
  const [info, setInfo] = createSignal<DockerInfo | null>(null);
  const [locked, setLocked] = createSignal(false);
  const [error, setError] = createSignal("");
  const [view, setView] = createSignal<View>(
    untrack(() => {
      const p = props.win.props;
      if (p.project) return { kind: "project", name: String(p.project) };
      return p.section === "images" || p.section === "volumes" || p.section === "networks" ? { kind: p.section } : { kind: "containers" };
    })
  );

  createEffect(
    () => props.win.id,
    (id) => provideState(id, () => ((v => ({ project: v.kind === "project" ? v.name : undefined, section: v.kind === "project" ? undefined : v.kind }))(view())))
  );
  // opened on a project while already open (the widget)
  createEffect(
    () => ({ project: props.win.props.project as string | undefined, asked: props.win.asked }),
    ({ project, asked }) => {
      if (asked && project) setView({ kind: "project", name: project });
    }
  );
  const [list, setList] = createSignal<Container[] | null>(null);
  const [stats, setStats] = createSignal<Record<string, ContainerStats>>({});
  const [saved, setSaved] = createSignal<ComposeProject[]>([]);
  const [busy, setBusy] = createSignal<Set<string>>(new Set());
  const [sheet, setSheet] = createSignal<null | "run" | "new">(null);
  const [updates, setUpdates] = createSignal<ImageUpdates | null>(null);
  /** the open project's actions, for the menu bar */
  const [projectMenu, setProjectMenu] = createSignal<(() => MenuItem[]) | null>(null);
  const [deleting, setDeleting] = createSignal<Project | null>(null);
  const [updatingAll, setUpdatingAll] = createSignal<{ done: number; total: number; current: string } | null>(null);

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
      if (i.installed && i.running !== false && !i.locked && !i.error) {
        loadList();
        if (!updates()) loadUpdates();
      }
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
      checkNew(l);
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

  async function loadUpdates() {
    try {
      const u = await api.imageUpdates();
      setUpdates(u);
      if (Date.now() - u.checked > 6 * 3600_000) checkUpdates(true);
    } catch {
      /* the list says what's wrong */
    }
  }
  let checking = false;
  /** asks the registries; quiet: no toast (on opening, after a job) */
  async function checkUpdates(quiet: boolean) {
    if (checking) return;
    checking = true;
    try {
      const u = await api.checkImageUpdates();
      setUpdates(u);
      if (quiet) return;
      const n = Object.values(u.containers).filter((s) => s === "update").length;
      const errs = Object.entries(u.errors ?? {});
      if (n) toast(t("ctr.updatesFound", { count: n }));
      else if (errs.length) toast(t("ctr.updatesUnknown", { image: errs[0][0], error: errs[0][1] }), "error");
      else toast(t("ctr.upToDate"));
    } catch (e) {
      if (!quiet) toastError(e);
    } finally {
      checking = false;
    }
  }
  /** containers made since the last check, once each */
  const askedFor = new Set<string>();
  function checkNew(l: Container[]) {
    const u = updates();
    if (!u?.checked || checking) return;
    const fresh = l.filter((c) => !u.containers[c.id] && !askedFor.has(c.id));
    if (!fresh.length) return;
    fresh.forEach((c) => askedFor.add(c.id));
    checkUpdates(true);
  }
  const hasUpdate = (id: string) => updates()?.containers[id] === "update";

  /** the images an update left behind: untagged and used by nothing */
  const cleanOldImages = () => api.dockerPrune("images").catch(() => undefined);

  const [updating, setUpdating] = createSignal<string[]>([]);
  async function update(c: Container) {
    if (updatingAll()) return;
    mark(c.id, true);
    setUpdating((l) => [...l, c.id]);
    try {
      const r = await withAdmin(() => api.updateContainer(c.id));
      if (!r) return;
      if (r.warning) toast(t("ctr.updatedWarning", { name: c.name, warning: r.warning }), "error");
      else toast(t("ctr.containerUpdated", { name: c.name }));
      await cleanOldImages();
      await loadList();
      checkUpdates(true);
      return r.id;
    } catch (e) {
      if (c.project && e instanceof ApiError && e.code === "shared_network") toast(t("ctr.updateShared", { name: c.name, project: c.project }), "error");
      else toastError(e);
    } finally {
      mark(c.id, false);
      setUpdating((l) => l.filter((id) => id !== c.id));
    }
  }

  async function rollback(c: Container, previous: NonNullable<ContainerDetails["previous"]>) {
    const date = formatDate(previous.created);
    const version = previous.version ? t("ctr.versionNumber", { version: previous.version, date }) : t("ctr.versionOf", { date });
    if (!(await confirmAction(t("ctr.rollbackTitle", { name: c.name, version }), t("ctr.rollbackText"), t("ctr.rollback")))) return;
    mark(c.id, true);
    try {
      const r = await withAdmin(() => api.rollbackContainer(c.id));
      if (!r) return;
      if (r.warning) toast(r.warning, "error");
      else toast(t("ctr.rolledBack", { name: c.name }));
      await loadList();
      checkUpdates(true);
      return r.id;
    } catch (e) {
      toastError(e);
    } finally {
      mark(c.id, false);
    }
  }

  /** every project, then every other container, one after the other */
  async function updateAll() {
    const ups = (list() ?? []).filter((c) => hasUpdate(c.id));
    const names = [...new Set(ups.flatMap((c) => (c.project ? [c.project] : [])))];
    const singles = ups.filter((c) => !c.project);
    const total = names.length + singles.length;
    const failed: string[] = [];
    let done = 0;
    try {
      for (const name of names) {
        setUpdatingAll({ done, total, current: name });
        const p = projects().find((x) => x.name === name);
        try {
          if (!p?.dir) throw new Error();
          const j = await withAdmin(() => api.composeAction({ name, dir: p.dir!, file: p.file }, "update"));
          if (!j) return;
          for (;;) {
            await new Promise((r) => setTimeout(r, 2000));
            const s = (await api.composeJob(name, 1e9)).job;
            if (!s?.running) {
              if (s && !s.success) failed.push(name);
              break;
            }
          }
        } catch {
          failed.push(name);
        }
        done++;
      }
      for (const c of singles) {
        setUpdatingAll({ done, total, current: c.name });
        try {
          if (!(await withAdmin(() => api.updateContainer(c.id)))) return;
        } catch {
          failed.push(c.name);
        }
        done++;
      }
      if (failed.length) toast(t("ctr.updateAllFailed", { names: failed.join(", ") }), "error");
      else toast(t("ctr.updateAllDone", { count: total }));
    } finally {
      setUpdatingAll(null);
      await cleanOldImages();
      await loadList();
      checkUpdates(true);
    }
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
      t("ctr.removeTitle", { name: c.name }),
      isUp(c) ? t("ctr.removeUpText") : t("ctr.removeText"),
      t("common.remove"),
      true,
    );
    if (!ok) return;
    mark(c.id, true);
    try {
      await withAdmin(() => api.removeContainer(c.id));
      await loadList();
      toast(t("ctr.removed", { name: c.name }));
    } catch (e) {
      toastError(e);
    } finally {
      mark(c.id, false);
    }
  }

  async function shell(c: Container) {
    if (info()?.access !== "direct" && !(await ensureAdmin())) return;
    launch("terminal", { container: c.name });
  }

  const ctx: Ctx = {
    stats,
    busy: (k) => busy().has(k),
    act,
    remove,
    shell,
    openProject: (name) => setView({ kind: "project", name }),
    hasUpdate,
    update,
    updating: (id) => updating().includes(id),
    rollback,
  };

  async function openExisting() {
    const file = await pickFile({ title: t("ctr.openProjectTitle"), message: t("ctr.openProjectText"), extensions: ["yaml", "yml"], confirm: t("common.open") });
    if (!file) return;
    const dir = dirName(file);
    const name = await askText(t("ctr.projectName"), toProjectName(baseName(dir)) || "project", {
      message: t("ctr.projectNameHint"),
      confirm: t("ctr.addProject"),
    });
    if (!name) return;
    if (!PROJECT_NAME.test(name)) {
      toast(t("ctr.badProjectName"), "error");
      return;
    }
    if (projects().some((p) => p.name === name)) {
      toast(t("ctr.projectExists", { name }), "error");
      return;
    }
    saveProjects([...saved(), { name, dir, file }]);
    setView({ kind: "project", name });
  }

  const running = () => (list() ?? []).filter(isUp).length;
  const projectUpdates = (name: string) => (list() ?? []).filter((c) => c.project === name && hasUpdate(c.id)).length;

  useMenus(() => props.win, () => [
    {
      label: t("menus.file"),
      items: () => [
        { label: t("ctr.newContainer"), disabled: !ready(), action: () => setSheet("run") },
        { label: t("ctr.newProject"), disabled: !ready(), action: () => setSheet("new") },
        { label: t("ctr.openExisting"), disabled: !ready(), action: openExisting },
      ],
    },
    editMenu(),
    {
      label: t("menus.view"),
      items: () => [
        { label: t("apps.containers.name"), checked: view().kind === "containers", disabled: !ready(), action: () => setView({ kind: "containers" }) },
        { label: t("ctr.imagesTitle"), checked: view().kind === "images", disabled: !ready(), action: () => setView({ kind: "images" }) },
        { label: t("ctr.volumesTitle"), checked: view().kind === "volumes", disabled: !ready(), action: () => setView({ kind: "volumes" }) },
        { label: t("ctr.networks"), checked: view().kind === "networks", disabled: !ready(), action: () => setView({ kind: "networks" }) },
        {
          label: t("ctr.projects"),
          disabled: !ready() || !projects().length,
          submenu: projects().map((p) => ({ label: p.name, checked: projectName() === p.name, action: () => setView({ kind: "project", name: p.name }) })),
        },
        "separator",
        { label: t("updates.check"), disabled: !ready(), action: () => checkUpdates(false) },
        { label: t("files.refresh"), action: () => (loadInfo(), loadList(), loadSaved()) },
      ],
    },
    ...(projectMenu() ? [{ label: t("ctr.project"), items: () => projectMenu()?.() ?? [] }] : []),
  ]);
  const projectName = () => {
    const v = view();
    return v.kind === "project" ? v.name : "";
  };

  return (
    <Show when={gate() === "ok"} fallback={<Gate state={gate()} info={info()} error={error()} starting={starting()} onUnlock={unlock} onStart={startDocker} onRetry={() => (setError(""), loadInfo())} />}>
    <div class="ctr">
      <Sidebar app="containers">
        <SideItem icon={<IconBox size={16} />} label={t("apps.containers.name")} count={list() ? `${running()}/${list()!.length}` : ""} current={view().kind === "containers"} onClick={() => setView({ kind: "containers" })} />
        <SideItem icon={<IconLayers size={16} />} label={t("ctr.imagesTitle")} current={view().kind === "images"} onClick={() => setView({ kind: "images" })} />
        <SideItem icon={<IconCylinder size={16} />} label={t("ctr.volumesTitle")} current={view().kind === "volumes"} onClick={() => setView({ kind: "volumes" })} />
        <SideItem icon={<IconPorts size={16} />} label={t("ctr.networks")} current={view().kind === "networks"} onClick={() => setView({ kind: "networks" })} />
        <div class="side-section ctr-projects">
          <SideTitle
            action={
              <button
                class="icon-btn"
                title={t("ctr.newOrExisting")}
                disabled={!ready()}
                onClick={(e) =>
                  openMenuAt(e.currentTarget, [
                    { label: t("ctr.newProject"), action: () => setSheet("new") },
                    { label: t("ctr.openExisting"), action: openExisting },
                  ])
                }
              >
                <IconPlus size={12} />
              </button>
            }
          >
            {t("ctr.projects")}
          </SideTitle>
          <For each={projects()} keyed={(p) => p.name}>
            {(p) => (
              <SideItem
                icon={<IconStack size={16} />}
                label={p().name}
                count={
                  p().total ? (
                    <>
                      <Show when={projectUpdates(p().name)}>
                        <span class="ctr-upd-dot" />
                      </Show>
                      {`${p().up}/${p().total}`}
                    </>
                  ) : (
                    ""
                  )
                }
                current={projectName() === p().name}
                title={projectUpdates(p().name) ? `${p().dir ?? ""}\n${t("ctr.updatesFound", { count: projectUpdates(p().name) })}` : p().dir}
                onClick={() => setView({ kind: "project", name: p().name })}
                onContextMenu={(e) => openMenu(e, [{ label: t("ctr.deleteProject"), danger: true, action: () => setDeleting(p()) }])}
              />
            )}
          </For>
          <Show when={ready() && list() && !projects().length}>
            <div class="side-empty">{t("ctr.noProject")}</div>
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
                        {t("common.retry")}
                      </button>
                    </div>
                  </Show>
                  <Show when={view().kind === "containers"}>
                    <ContainersView
                      ctx={ctx}
                      list={list()}
                      version={i().version}
                      updatingAll={updatingAll()}
                      onUpdateAll={updateAll}
                      onRun={() => setSheet("run")}
                      onCheckUpdates={() => checkUpdates(false)}
                      onChanged={loadList}
                    />
                  </Show>
                  <Show when={view().kind === "images"}>
                    <ImagesView onError={failed} onRun={() => setSheet("run")} />
                  </Show>
                  <Show when={view().kind === "volumes"}>
                    <VolumesView onError={failed} />
                  </Show>
                  <Show when={view().kind === "networks"}>
                    <NetworksView onError={failed} />
                  </Show>
                  <Show when={projectName()} keyed>
                    {(name) => (
                      <ProjectView
                        ctx={ctx}
                        name={name}
                        project={projects().find((p) => p.name === name)}
                        containers={(list() ?? []).filter((c) => c.project === name)}
                        onChanged={loadList}
                        updates={projectUpdates(name)}
                        onCheckUpdates={() => checkUpdates(false)}
                        onJobDone={() => checkUpdates(true)}
                        onMenu={(m) => setProjectMenu(() => m)}
                        onDelete={() => setDeleting(projects().find((p) => p.name === name) ?? null)}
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
            if (warning) toast(t("ctr.createdNotStarted", { name, warning }), "error");
            else toast(t("ctr.started", { name }));
          }}
        />
      </Show>
      <Show when={deleting()}>
        {(p) => (
          <DeleteProjectSheet
            project={p()}
            onCancel={() => {
              setDeleting(null);
              loadList();
            }}
            onDone={(name) => {
              setDeleting(null);
              saveProjects(saved().filter((s) => s.name !== name));
              if (projectName() === name) setView({ kind: "containers" });
              loadList();
              toast(t("ctr.projectDeleted", { name }));
            }}
          />
        )}
      </Show>
      <Show when={sheet() === "new"}>
        <NewProjectSheet
          taken={(n) => projects().some((p) => p.name === n)}
          onCancel={() => setSheet(null)}
          onCreated={(p) => {
            setSheet(null);
            forgetFiles(p);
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
        <h2>{t("ctr.noDocker")}</h2>
        <p>{t("ctr.noDockerText")}</p>
        <div class="ctr-gate-actions">
          <button class="btn btn-primary" onClick={() => launch("packages", { query: "docker" })}>
            {t("ctr.findDocker")}
          </button>
          <button class="btn" onClick={props.onRetry}>
            {t("ctr.checkAgain")}
          </button>
        </div>
      </Show>
      <Show when={props.state === "stopped"}>
        <ContainersAppIcon size={72} />
        <h2>{t("ctr.notRunning")}</h2>
        <p>{t("ctr.notRunningText")}</p>
        <div class="ctr-gate-actions">
          <button class="btn btn-primary" disabled={props.starting} onClick={props.onStart}>
            {props.starting ? t("services.starting") : t("ctr.startDocker")}
          </button>
          <button class="btn" onClick={() => launch("services", { unit: "docker.service" })}>
            {t("ctr.openServices")}
          </button>
        </div>
      </Show>
      <Show when={props.state === "locked"}>
        <IconLock size={34} />
        <h2>{t("ctr.needsAdmin")}</h2>
        <p>{t("ctr.needsAdminText")}</p>
        <div class="ctr-gate-actions">
          <button class="btn btn-primary" onClick={props.onUnlock}>
            {t("logs.unlock")}
          </button>
        </div>
      </Show>
      <Show when={props.state === "error"}>
        <IconWarning size={34} />
        <h2>{t("ctr.noAnswer")}</h2>
        <p class="ctr-gate-error">{props.info?.error || props.error}</p>
        <div class="ctr-gate-actions">
          <button class="btn" onClick={props.onRetry}>
            {t("common.retry")}
          </button>
        </div>
      </Show>
    </div>
  );
}

function ContainersView(props: {
  ctx: Ctx;
  list: Container[] | null;
  version?: string;
  updatingAll: { done: number; total: number; current: string } | null;
  onUpdateAll: () => void;
  onRun: () => void;
  onCheckUpdates: () => void;
  onChanged: () => void;
}) {
  const toUpdate = () => (props.list ?? []).filter((c) => props.ctx.hasUpdate(c.id)).length;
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
    const ok = await confirmAction(t("ctr.pruneTitle", { count: n }), t("ctr.pruneText"), t("common.remove"), true);
    if (!ok) return;
    try {
      const r = await withAdmin(() => api.dockerPrune("containers"));
      if (r) toast(r.space ? t("ctr.prunedFreed", { count: r.removed, size: formatSize(r.space) }) : t("ctr.pruned", { count: r.removed }));
      props.onChanged();
    } catch (e) {
      toastError(e);
    }
  }

  return (
    <>
      <Toolbar
        title={t("apps.containers.name")}
        subtitle={props.list ? `${t("ctr.runningOf", { n: (props.list ?? []).filter(isUp).length, count: (props.list ?? []).length })}${props.version ? ` · Docker ${props.version}` : ""}` : t("common.loading")}
      >
        <div class="segmented segmented-text">
          <button class={{ on: filter() === "all" }} aria-pressed={filter() === "all" ? "true" : "false"} onClick={() => setFilter("all")}>
            {t("services.all")}
          </button>
          <button class={{ on: filter() === "running" }} aria-pressed={filter() === "running" ? "true" : "false"} onClick={() => setFilter("running")}>
            {t("services.running")}
          </button>
        </div>
        <button class="btn btn-small btn-primary" onClick={props.onRun}>
          <IconPlus size={12} /> {t("ctr.runEllipsis")}
        </button>
        <button
          class="icon-btn"
          title={t("users.more")}
          onClick={(e) =>
            openMenuAt(e.currentTarget, [
              { label: t("updates.check"), action: props.onCheckUpdates },
              "separator",
              { label: t("ctr.removeStopped"), disabled: !stopped(), action: pruneStopped },
            ])
          }
        >
          ⋯
        </button>
        <SearchField value={query()} onInput={setQuery} placeholder={t("ctr.search")} />
      </Toolbar>
      <Show when={props.updatingAll || toUpdate()}>
        <div class="banner ctr-banner ctr-upd-banner">
          <Show when={props.updatingAll} fallback={<span>{t("ctr.updatesFound", { count: toUpdate() })}</span>}>
            {(u) => (
              <>
                <span class="ctr-spinner small" />
                <span>{t("ctr.updatingAll", { name: u().current, n: u().done + 1, total: u().total })}</span>
              </>
            )}
          </Show>
          <span class="toolbar-spacer" />
          <Show when={!props.updatingAll}>
            <button class="btn btn-small" onClick={props.onUpdateAll}>
              {t("ctr.updateAll")}
            </button>
          </Show>
        </div>
      </Show>
      <ContainerList
        ctx={props.ctx}
        containers={shown()}
        grouped
        empty={(props.list ?? []).length ? t("ctr.noMatch") : t("ctr.none")}
        loading={!props.list}
      />
    </>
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

  async function update(c: Container) {
    const shown = selected() === c.id;
    const id = await props.ctx.update(c);
    if (id && shown) setSelected(id);
  }

  const menu = (c: Container): MenuItem[] => [
    ...(isUp(c)
      ? ([
          { label: t("services.stop"), action: () => props.ctx.act(c, "stop") },
          { label: t("updates.restart"), action: () => props.ctx.act(c, "restart") },
          c.state === "paused" ? { label: t("activity.resume"), action: () => props.ctx.act(c, "unpause") } : { label: t("ctr.pause"), action: () => props.ctx.act(c, "pause") },
          { label: t("ctr.forceStop"), action: () => props.ctx.act(c, "kill") },
        ] as MenuItem[])
      : ([{ label: t("services.start"), action: () => props.ctx.act(c, "start") }] as MenuItem[])),
    ...(props.ctx.hasUpdate(c.id) ? ([{ label: t("updates.update"), disabled: props.ctx.busy(c.id), action: () => update(c) }] as MenuItem[]) : []),
    "separator",
    { label: t("ctr.showLogs"), action: () => setSelected(c.id) },
    { label: t("ctr.openShell"), disabled: c.state !== "running", action: () => props.ctx.shell(c) },
    ...(c.project ? ([{ label: t("ctr.openProject", { name: c.project }), action: () => props.ctx.openProject(c.project!) }] as MenuItem[]) : []),
    "separator",
    { label: t("ctr.copyId"), action: () => navigator.clipboard.writeText(c.id) },
    { label: t("alerts.removeEllipsis"), action: () => props.ctx.remove(c) },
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
      <div class="ctr-list" onKeyDown={rowKeys}>
        <Show when={!props.loading} fallback={<div class="placeholder">{t("common.loading")}</div>}>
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
                            <h4 class="ctr-group-head plain">{t("ctr.others")}</h4>
                          </Show>
                        }
                      >
                        <div class="ctr-group-head">
                          <button class={["ctr-chevron", { open: open() }]} aria-label={open() ? t("ctr.collapse") : t("ctr.expand")} onClick={() => toggle(g().project)}>
                            <IconChevronDown size={12} />
                          </button>
                          <span class={["ctr-dot", up() === g().items.length ? "ok" : up() ? "warn" : "off"]} />
                          <button class="link-btn ctr-group-name" title={t("ctr.openTheProject")} onClick={() => props.ctx.openProject(g().project)}>
                            {g().project}
                          </button>
                          <span class="muted">
                            Compose · {t("ctr.upOf", { up: up(), count: g().items.length })}
                          </span>
                        </div>
                      </Show>
                    </Show>
                    <Show when={open()}>
                      <div class="upd-rows ctr-rows">
                        <For each={g().items} keyed={(c) => c.id}>
                          {(c) => (
                            <div
                              data-row
                              tabindex="0"
                              role="group"
                              aria-label={`${c().service ?? c().name}, ${statusText(c())}`}
                              class={["ctr-row", { selected: selected() === c().id, busy: props.ctx.busy(c().id) }]}
                              onClick={() => setSelected(selected() === c().id ? null : c().id)}
                              onContextMenu={(e) => openMenu(e, menu(c()))}
                            >
                              <span class={["ctr-dot", dot(c())]} title={c().state} />
                              <span class="ctr-name">
                                <strong>
                                  {c().service ?? c().name}
                                  <Show when={props.ctx.hasUpdate(c().id)}>
                                    <button
                                      class="chip ctr-upd"
                                      title={t("ctr.updateHint")}
                                      disabled={props.ctx.busy(c().id)}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        update(c());
                                      }}
                                    >
                                      {props.ctx.updating(c().id) ? t("ctr.updating") : t("ctr.updateChip")}
                                    </button>
                                  </Show>
                                </strong>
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
                                      title={t("ctr.openPort", { port: p.public!, inner: `${p.private}/${p.type}` })}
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
                              <span class="ctr-num" title={t("widgets.memory")}>
                                {props.ctx.stats()[c().id] ? formatMemory(props.ctx.stats()[c().id].mem) : ""}
                              </span>
                              <span class="ctr-status muted">
                                {statusText(c())}
                                <Show when={c().health}>
                                  <span class={["badge", "ctr-health", c().health!]}>{healthText(c().health!)}</span>
                                </Show>
                              </span>
                              <span class="ctr-acts" onClick={(e) => e.stopPropagation()}>
                                <Show
                                  when={isUp(c())}
                                  fallback={
                                    <button class="icon-btn" title={t("services.start")} disabled={props.ctx.busy(c().id)} onClick={() => props.ctx.act(c(), "start")}>
                                      <IconPlay size={13} />
                                    </button>
                                  }
                                >
                                  <button class="icon-btn" title={t("services.stop")} disabled={props.ctx.busy(c().id)} onClick={() => props.ctx.act(c(), "stop")}>
                                    <IconStop size={13} />
                                  </button>
                                </Show>
                                <button class="icon-btn" title={t("users.more")} onClick={(e) => openMenu(e, menu(c()))}>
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
            hasUpdate={props.ctx.hasUpdate(c().id)}
            updating={props.ctx.updating(c().id)}
            onUpdate={() => update(c())}
            onAct={(a) => props.ctx.act(c(), a)}
            onRemove={() => props.ctx.remove(c())}
            onShell={() => props.ctx.shell(c())}
            onRollback={async (p) => {
              const id = await props.ctx.rollback(c(), p);
              if (id) setSelected(id);
            }}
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
  hasUpdate: boolean;
  updating: boolean;
  onUpdate: () => void;
  onAct: (a: "start" | "stop" | "restart") => void;
  onRemove: () => void;
  onShell: () => void;
  onRollback: (previous: NonNullable<ContainerDetails["previous"]>) => void;
  onClose: () => void;
}) {
  const [view, setView] = createSignal<"logs" | "details">("logs");
  const [previous, setPrevious] = createSignal<ContainerDetails["previous"]>(undefined);
  createEffect(
    () => props.container.id,
    (id) => {
      let left = false;
      setPrevious(undefined);
      api.container(id).then(
        (d) => left || setPrevious(d.previous),
        () => {}
      );
      return () => (left = true);
    }
  );
  const [width, setWidth] = createSignal(Number(localStorage.getItem("ctr.paneWidth")) || 0);
  const resize = (e: PointerEvent) => {
    const pane = (e.currentTarget as HTMLElement).parentElement!;
    const split = pane.parentElement!.getBoundingClientRect();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setWidth(Math.round(Math.min(Math.max(split.right - ev.clientX, 320), split.width - 340)));
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      localStorage.setItem("ctr.paneWidth", String(width()));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    e.preventDefault();
  };
  return (
    <aside class="ctr-pane" style={width() ? { width: `${width()}px` } : undefined}>
      <div class="ctr-pane-resize" onPointerDown={resize} onDblClick={() => (setWidth(0), localStorage.removeItem("ctr.paneWidth"))} />
      <header class="ctr-pane-head">
        <span class={["ctr-dot", dot(props.container)]} />
        <div class="ctr-pane-title">
          <h3>{props.container.name}</h3>
          <p class="muted">
            {props.container.image} · {statusText(props.container)}
          </p>
        </div>
        <button class="icon-btn" title={t("common.close")} onClick={props.onClose}>
          ✕
        </button>
      </header>
      <div class="ctr-pane-acts">
        <Show
          when={isUp(props.container)}
          fallback={
            <button class="btn btn-small btn-primary" disabled={props.busy} onClick={() => props.onAct("start")}>
              {t("services.start")}
            </button>
          }
        >
          <button class="btn btn-small" disabled={props.busy} onClick={() => props.onAct("stop")}>
            {t("services.stop")}
          </button>
        </Show>
        <button class="btn btn-small" disabled={props.busy} onClick={() => props.onAct("restart")}>
          {t("updates.restart")}
        </button>
        <button class="btn btn-small" disabled={props.container.state !== "running"} onClick={props.onShell}>
          {t("ctr.openShell")}
        </button>
        <Show when={props.hasUpdate}>
          <button class="btn btn-small" disabled={props.busy} onClick={props.onUpdate} title={t("ctr.updateHint")}>
            {props.updating ? t("ctr.updating") : t("updates.update")}
          </button>
        </Show>
        <Show when={previous()}>
          {(p) => (
            <button class="btn btn-small" disabled={props.busy} onClick={() => props.onRollback(p())}>
              {t("ctr.previousVersion")}
            </button>
          )}
        </Show>
        <button class="btn btn-small ctr-remove" disabled={props.busy} onClick={props.onRemove}>
          {t("alerts.removeEllipsis")}
        </button>
        <span class="toolbar-spacer" />
        <Show when={props.stats}>
          {(s) => (
            <span class="muted ctr-pane-stats">
              CPU {pct(s().cpu)} · {formatMemory(s().mem)}
              {s().memLimit ? ` / ${formatMemory(s().memLimit)}` : ""}
            </span>
          )}
        </Show>
      </div>
      <div class="ctr-pane-tabs">
        <div class="segmented segmented-text">
          <button class={{ on: view() === "logs" }} aria-pressed={view() === "logs" ? "true" : "false"} onClick={() => setView("logs")}>
            {t("apps.logs.name")}
          </button>
          <button class={{ on: view() === "details" }} aria-pressed={view() === "details" ? "true" : "false"} onClick={() => setView("details")}>
            {t("ctr.details")}
          </button>
        </div>
      </div>
      <Show when={props.container.id} keyed>
        {(id) => (
          <Show when={view() === "logs"} fallback={<DetailsView id={id} />}>
            <LogsView id={id} />
          </Show>
        )}
      </Show>
    </aside>
  );
}

const timeFmt = timeFormat({ hour: "2-digit", minute: "2-digit", second: "2-digit" });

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
        <p class="muted ctr-logs-empty">{t("ctr.noOutput")}</p>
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
            <p class="muted">{t("common.loading")}</p>
          </Show>
        }
      >
        {(c) => (
          <>
            <section>
              <h4>{t("ctr.general")}</h4>
              {row("ID", shortId(c().id))}
              {row(t("ctr.image"), `${c().image} (${shortId(c().imageId)})`)}
              {row(t("ctr.created"), formatDate(c().created))}
              {row(c().state === "running" ? t("ctr.startedRow") : t("ctr.lastStarted"), c().startedAt ? formatDate(c().startedAt) : "")}
              {row(t("ctr.stopped"), c().state !== "running" && c().finishedAt ? `${formatDate(c().finishedAt)} · ${t("ctr.exitCode", { code: c().exitCode })}` : "")}
              {row(t("ctr.error"), c().error)}
              {row(t("ctr.health"), c().health)}
              {row(t("services.restartPolicy"), c().restartPolicy || "no")}
              {row(t("services.restarts"), c().restartCount || "")}
              {row(t("ctr.command"), [...(c().entrypoint ?? []), ...(c().cmd ?? [])].join(" "))}
              {row(t("ctr.workdir"), c().workingDir)}
              {row(t("activity.user"), c().user)}
            </section>
            <Show when={c().mounts.length}>
              <section>
                <h4>{t("ctr.storage")}</h4>
                <For each={c().mounts}>
                  {(m) => (
                    <div class="ctr-kv">
                      <span class="muted">{m.type === "volume" ? t("ctr.volumeName", { name: m.name && m.name.length > 20 ? shortId(m.name) : (m.name ?? "") }) : m.type === "bind" ? t("ctr.folder") : m.type}</span>
                      <span>
                        <Show when={m.type === "bind"} fallback={<code>{m.destination}</code>}>
                          <button class="link-btn" title={t("disks.openInFiles")} onClick={() => launch("files", { path: m.source })}>
                            {m.source}
                          </button>{" "}
                          → <code>{m.destination}</code>
                        </Show>
                        {m.readOnly ? ` (${t("disks.readOnly")})` : ""}
                      </span>
                    </div>
                  )}
                </For>
              </section>
            </Show>
            <Show when={c().networks.length}>
              <section>
                <h4>{t("ctr.networks")}</h4>
                <For each={c().networks}>{(n) => row(n.name, n.ip || "—")}</For>
              </section>
            </Show>
            <Show when={(c().env ?? []).length}>
              <section>
                <h4>
                  {t("ctr.environment")}
                  <button class="link-btn ctr-env-toggle" onClick={() => setShowEnv(!showEnv())}>
                    {showEnv() ? t("ctr.hideValues") : t("ctr.showValues")}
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
                <h4>{t("ctr.labels")}</h4>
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
  up: [t("ctr.deploying"), t("ctr.deployed"), t("ctr.deployFailed")],
  update: [t("ctr.updating"), t("ctr.updated"), t("ctr.updateFailed")],
  redeploy: [t("ctr.redeploying"), t("ctr.redeployed"), t("ctr.redeployFailed")],
  down: [t("ctr.downing"), t("ctr.downed"), t("ctr.downFailed")],
  pull: [t("ctr.pullingImages"), t("ctr.imagesPulled"), t("ctr.pullImagesFailed")],
  restart: [t("ctr.restarting"), t("ctr.restarted"), t("ctr.restartFailed")],
  stop: [t("ctr.stopping"), t("ctr.stopped"), t("ctr.stopFailed")],
};

function ProjectView(props: {
  ctx: Ctx;
  name: string;
  project?: Project;
  containers: Container[];
  /** containers with a newer image */
  updates: number;
  onChanged: () => void;
  onCheckUpdates: () => void;
  /** a job that may change the images finished */
  onJobDone: () => void;
  /** gives the project's actions to the menu bar (null when it closes) */
  onMenu: (items: (() => MenuItem[]) | null) => void;
  onDelete: () => void;
}) {
  const [tab, setTab] = createSignal<"services" | "logs" | "file" | "env">("services");
  const [job, setJob] = createSignal<ComposeJob | null>(null);
  const [jobLines, setJobLines] = createSignal<string[]>([]);
  const [showOutput, setShowOutput] = createSignal(false);
  const [dismissed, setDismissed] = createSignal(false);
  const jobId = (j: ComposeJob) => `compose:${props.name}:${j.started}`;
  function dismissJob(j: ComposeJob) {
    closeJob(jobId(j));
    setDismissed(true);
  }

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
    // on opening: only a failure that wasn't closed is still worth showing
    if (!j.running && !wasRunning && (j.success || jobClosed(jobId(j)))) setDismissed(true);
    if (j.running) {
      wasRunning = true;
      timer = setTimeout(poll, 1000);
    } else if (wasRunning) {
      wasRunning = false;
      const titles = JOB_TITLES[j.action] ?? ["", t("ctr.done"), t("ctr.failed")];
      if (j.success) {
        toast(`${props.name}: ${titles[1]}.`);
        const id = jobId(j);
        setTimeout(() => {
          const now = job();
          if (alive && now && !now.running && jobId(now) === id && !showOutput()) dismissJob(now);
        }, DONE_FOR);
        if (j.action === "update") api.dockerPrune("images").catch(() => undefined);
        if (["up", "update", "redeploy", "pull"].includes(j.action)) props.onJobDone();
      } else {
        toast(`${props.name}: ${titles[2]}.`, "error");
        setShowOutput(true);
      }
      props.onChanged();
    }
  }

  onSettled(() => {
    poll();
    props.onMenu(menu);
    return () => {
      alive = false;
      clearTimeout(timer);
      props.onMenu(null);
    };
  });

  async function run(action: ComposeAction) {
    const p = spec();
    if (!p) return;
    if (action === "down") {
      const ok = await confirmAction(
        t("ctr.downTitle", { name: props.name }),
        t("ctr.downText"),
        t("common.remove"),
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

  const composeDirty = () => !!spec() && composeFile(spec()!).dirty();
  const envDirty = () => !!spec() && envFile(spec()!).dirty();
  const [saving, setSaving] = createSignal(false);

  /** save what is being edited, then up. The .env first: the compose file is
   *  checked with its variables */
  async function deploy() {
    const p = spec();
    if (!p || saving()) return;
    const compose = composeFile(p);
    const env = envFile(p);
    setSaving(true);
    try {
      if (env.dirty() && !(await env.save())) return;
      if (compose.dirty()) {
        const v = await api.composeValidate(p, compose.text());
        if (!v.ok) {
          setTab("file");
          toast(cleanError(v.error || t("ctr.rejected")), "error");
          return;
        }
        if (!(await compose.save())) return;
      }
    } catch (e) {
      toastError(e);
      return;
    } finally {
      setSaving(false);
    }
    await run("up");
  }
  const deployLabel = () => (composeDirty() || envDirty() ? t("ctr.saveDeploy") : t("ctr.deploy"));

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
    return (JOB_TITLES[j.action] ?? [t("ctr.working"), t("ctr.done"), t("ctr.failed")])[j.running ? 0 : j.success ? 1 : 2];
  };

  const more = (): MenuItem[] => [
    ...(spec()
      ? ([
          { label: t("ctr.redeploy"), disabled: running(), action: () => run("redeploy") },
          { label: t("updates.restart"), disabled: running() || !up(), action: () => run("restart") },
          "separator",
          { label: t("updates.check"), action: props.onCheckUpdates },
          { label: t("ctr.pullImages"), disabled: running(), action: () => run("pull") },
          "separator",
          { label: t("code.openFolderTitle"), action: () => launch("files", { path: props.project!.dir }) },
          "separator",
          { label: t("ctr.removeContainers"), disabled: running() || !props.containers.length, action: () => run("down") },
        ] as MenuItem[])
      : ([
          { label: t("updates.restart"), disabled: !up(), action: () => apiAction("restart") },
          { label: t("updates.check"), action: props.onCheckUpdates },
          "separator",
          { label: t("ctr.removeContainers"), disabled: !props.containers.length, action: () => apiAction("remove") },
        ] as MenuItem[])),
    { label: t("ctr.deleteProject"), danger: true, disabled: running(), action: props.onDelete },
  ];

  /** the menu bar's Project menu: the toolbar's actions, then the others */
  const menu = (): MenuItem[] =>
    spec()
      ? [
          { label: deployLabel(), disabled: running() || saving(), action: deploy },
          { label: t("updates.update"), disabled: running() || !props.updates, action: () => run("update") },
          { label: t("services.stop"), disabled: running() || !up(), action: () => run("stop") },
          "separator",
          ...more(),
        ]
      : [
          up()
            ? { label: t("services.stop"), action: () => apiAction("stop") }
            : { label: t("services.start"), disabled: !props.containers.length, action: () => apiAction("start") },
          "separator",
          ...more(),
        ];

  return (
    <>
      <Toolbar
        icon={<IconStack size={22} />}
        title={props.name}
        subtitle={
          <>
            {props.containers.length ? t("ctr.upOf", { up: up(), count: props.containers.length }) : t("ctr.notDeployed")}
            {props.project?.dir ? ` · ${props.project.dir}` : ` · ${t("ctr.folderUnknown")}`}
          </>
        }
      >
        <div class="segmented segmented-text">
          <button class={{ on: tab() === "services" }} aria-pressed={tab() === "services" ? "true" : "false"} onClick={() => setTab("services")}>
            {t("ctr.services")}
          </button>
          <button class={{ on: tab() === "logs" }} aria-pressed={tab() === "logs" ? "true" : "false"} onClick={() => setTab("logs")}>
            {t("apps.logs.name")}
          </button>
          <button class={{ on: tab() === "file" }} aria-pressed={tab() === "file" ? "true" : "false"} disabled={!spec()} onClick={() => setTab("file")}>
            {fileName()}
            <Show when={composeDirty()}>
              <span class="ctr-unsaved" title={t("editor.edited")} />
            </Show>
          </button>
          <button class={{ on: tab() === "env" }} aria-pressed={tab() === "env" ? "true" : "false"} disabled={!spec()} onClick={() => setTab("env")}>
            .env
            <Show when={envDirty()}>
              <span class="ctr-unsaved" title={t("editor.edited")} />
            </Show>
          </button>
        </div>
        <Show
          when={spec()}
          fallback={
            <Show
              when={up()}
              fallback={
                <button class="btn btn-small btn-primary" disabled={!props.containers.length} onClick={() => apiAction("start")}>
                  <IconPlay size={11} /> {t("services.start")}
                </button>
              }
            >
              <button class="btn btn-small" onClick={() => apiAction("stop")}>
                <IconStop size={10} /> {t("services.stop")}
              </button>
            </Show>
          }
        >
          <Show when={up()}>
            <button class="btn btn-small" disabled={running()} onClick={() => run("stop")}>
              <IconStop size={10} /> {t("services.stop")}
            </button>
          </Show>
          <Show when={props.updates}>
            <button class="btn btn-small" disabled={running()} onClick={() => run("update")} title={t("ctr.updateTitle")}>
              {t("updates.update")}
            </button>
          </Show>
          <button class="btn btn-small btn-primary" disabled={running() || saving()} onClick={deploy} title={t("ctr.deployTitle")}>
            <IconPlay size={11} /> {deployLabel()}
          </button>
        </Show>
        <button class="icon-btn" title={t("users.more")} onClick={(e) => openMenuAt(e.currentTarget, more())}>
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
            <span class="muted ctr-job-last">{job()!.running ? (jobLines().at(-1) ?? "") : job()!.success ? "" : t("ctr.exitCode", { code: job()!.exitCode })}</span>
            <span class="toolbar-spacer" />
            <button class="link-btn" onClick={() => setShowOutput(!showOutput())}>
              {showOutput() ? t("ctr.hideOutput") : t("ctr.showOutput")}
            </button>
            <Show when={!job()!.running}>
              <button class="icon-btn" title={t("ctr.dismiss")} onClick={() => dismissJob(job()!)}>
                ✕
              </button>
            </Show>
          </div>
          <Show when={showOutput()}>
            <pre class="ctr-job-out">{jobLines().join("\n") || t("ctr.noOutput")}</pre>
          </Show>
        </div>
      </Show>

      <Show when={!spec() && props.project}>
        <div class="banner ctr-banner">
          <IconWarning size={15} />
          <span>{t("ctr.noSpec")}</span>
        </div>
      </Show>

      <Show when={tab() === "services"}>
        <ContainerList ctx={props.ctx} containers={props.containers} empty={spec() ? t("ctr.notDeployedYet") : t("ctr.noContainer")} />
      </Show>
      <Show when={tab() === "logs"}>
        <StackLogs name={props.name} services={[...new Set(props.containers.map((c) => c.service ?? c.name))].sort()} />
      </Show>
      <Show when={tab() === "file" ? spec() : null}>{(p) => <ComposeEditor project={p()} />}</Show>
      <Show when={tab() === "env" ? spec() : null}>{(p) => <EnvEditor project={p()} />}</Show>
    </>
  );
}

function ComposeEditor(props: { project: ComposeProject }) {
  const file = untrack(() => composeFile(props.project));
  const { text, dirty } = file;
  const [problem, setProblem] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  // what docker compose says of the text as it is typed
  const [check, setCheck] = createSignal<{ state: "checking" | "ok" | "warn" | "bad"; msg: string; line: number | null; text: string }>({ state: "checking", msg: "", line: null, text: "" });
  let area: HTMLTextAreaElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;

  async function validate(content: string) {
    const n = ++seq;
    try {
      const v = await api.composeValidate(props.project, content);
      if (n !== seq) return;
      if (v.ok) setCheck({ state: v.warnings ? "warn" : "ok", msg: v.warnings ? cleanError(v.warnings.split("\n")[0]) : "", line: null, text: content });
      else {
        const msg = v.error || t("ctr.rejected");
        setCheck({ state: "bad", msg: cleanError(msg), line: errorLine(msg, content), text: content });
      }
    } catch (e) {
      if (n === seq) setCheck({ state: "warn", msg: t("ctr.checkFailed", { error: errText(e) }), line: null, text: content });
    }
  }
  const edited = (v: string) => {
    file.setText(v);
    setProblem("");
    clearTimeout(timer);
    setCheck((c) => ({ ...c, state: "checking" }));
    timer = setTimeout(() => validate(v), 500);
  };

  onSettled(() => {
    file.load().then((v) => {
      if (v !== undefined) validate(v);
    });
    return () => clearTimeout(timer);
  });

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
  async function save() {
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
      if (dirty()) await file.save();
    } catch (e) {
      setProblem(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="ctr-editor">
      <Show when={file.error()}>
        <div class="placeholder">{file.error()}</div>
      </Show>
      <Show when={file.loaded()}>
        <div class="ctr-editor-bar">
          <code class="muted">{file.path}</code>
          <span class="toolbar-spacer" />
          <Show when={dirty()}>
            <span class="muted ctr-editor-state">{t("editor.edited")}</span>
            <button class="btn btn-small" disabled={busy()} onClick={() => edited(file.saved())}>
              {t("server.revert")}
            </button>
          </Show>
          <button class="btn btn-small" disabled={busy() || !dirty() || check().state === "bad"} onClick={() => save()}>
            {t("common.save")}
          </button>
        </div>
        <Show when={problem()}>
          <pre class="ctr-editor-problem">{problem()}</pre>
        </Show>
        <CodeArea
          value={text()}
          label={baseName(file.path)}
          highlight={highlightYaml}
          badLine={check().state === "bad" ? check().line : null}
          ref={(el) => (area = el)}
          onInput={edited}
          onKeyDown={(e) => {
            const t = e.currentTarget;
            if ((e.ctrlKey || e.metaKey) && e.key === "s") {
              e.preventDefault();
              if (dirty() && !busy()) save();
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
            <span>{t("admin.checking")}</span>
          </Show>
          <Show when={check().state === "ok"}>
            <IconCheck size={14} />
            <span>{t("ctr.accepted")}</span>
          </Show>
          <Show when={check().state === "warn" || check().state === "bad"}>
            <IconWarning size={14} />
            <Show when={check().line} fallback={<span class="ctr-editor-msg">{check().msg}</span>}>
              {(l) => (
                <button class="link-btn ctr-editor-msg" title={t("ctr.goToLine")} onClick={() => goTo(l())}>
                  {t("ctr.lineMsg", { line: l(), msg: check().msg })}
                </button>
              )}
            </Show>
          </Show>
          <span class="toolbar-spacer" />
          <span class="muted">{t("ctr.yamlSpaces")}</span>
        </div>
      </Show>
    </div>
  );
}

/** every container of a project, in one stream, each line with its service */
function StackLogs(props: { name: string; services: string[] }) {
  const [lines, setLines] = createSignal<LogLine[]>([]);
  const [error, setError] = createSignal("");
  const [loaded, setLoaded] = createSignal(false);
  const [only, setOnly] = createSignal("");
  let cursor = "";
  let el: HTMLDivElement | undefined;
  let stick = true;
  let busy = false;

  async function poll() {
    if (busy) return;
    busy = true;
    try {
      const r = await api.projectLogs(props.name, cursor || undefined);
      if (r.lines.length) {
        setLines((l) => [...l, ...r.lines].slice(-Math.max(3000, 600 * props.services.length)));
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

  const services = () => props.services;
  const hue = (s: string) => {
    let h = 0;
    for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return h;
  };
  const shown = () => (only() ? lines().filter((l) => l.service === only()) : lines());

  return (
    <div class="ctr-stack-logs">
      <Show when={services().length > 1}>
        <div class="ctr-stack-filter">
          <Show
            when={services().length <= 3}
            fallback={
              <select class="select select-small" aria-label={t("ctr.service")} value={only()} onChange={(e) => setOnly(e.currentTarget.value)}>
                <option value="">{t("services.all")}</option>
                <For each={services()}>{(s) => <option value={s}>{s}</option>}</For>
              </select>
            }
          >
            <div class="segmented segmented-text">
              <button class={{ on: !only() }} aria-pressed={!only() ? "true" : "false"} onClick={() => setOnly("")}>
                {t("services.all")}
              </button>
              <For each={services()}>
                {(s) => (
                  <button class={{ on: only() === s }} aria-pressed={only() === s ? "true" : "false"} onClick={() => setOnly(s)}>
                    {s}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
      </Show>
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
          <p class="muted ctr-logs-empty">{t("ctr.noOutput")}</p>
        </Show>
        <For each={shown()}>
          {(l) => (
            <div class={["ctr-log", { err: l.err }]}>
              <span class="ctr-log-t">{timeFmt.format(l.t)}</span>
              <Show when={!only()}>
                <span class="ctr-log-svc" style={{ color: `hsl(${hue(l.service ?? "")} 65% 62%)` }}>
                  {l.service}
                </span>
              </Show>
              <span class="ctr-log-text">{l.text}</span>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

/** the project's .env: the variables its compose file reads */
function EnvEditor(props: { project: ComposeProject }) {
  const file = untrack(() => envFile(props.project));
  const { text, dirty } = file;
  const [problem, setProblem] = createSignal("");
  const [busy, setBusy] = createSignal(false);

  onSettled(() => void file.load());

  async function save() {
    setBusy(true);
    setProblem("");
    try {
      if (dirty() && !(await file.save())) return;
      // what the compose file makes of the variables now
      const compose = composeFile(props.project);
      const v = await api.composeValidate(props.project, compose.dirty() ? compose.text() : undefined);
      if (!v.ok) {
        setProblem(cleanError(v.error || t("ctr.rejected")));
      }
    } catch (e) {
      setProblem(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="ctr-editor">
      <Show when={file.error()}>
        <div class="placeholder">{file.error()}</div>
      </Show>
      <Show when={file.loaded()}>
        <div class="ctr-editor-bar">
          <code class="muted">{file.path}</code>
          <span class="toolbar-spacer" />
          <Show when={dirty()}>
            <span class="muted ctr-editor-state">{t("editor.edited")}</span>
            <button class="btn btn-small" disabled={busy()} onClick={() => file.setText(file.saved())}>
              {t("server.revert")}
            </button>
          </Show>
          <button class="btn btn-small" disabled={busy() || !dirty()} onClick={() => save()}>
            {t("common.save")}
          </button>
        </div>
        <Show when={problem()}>
          <pre class="ctr-editor-problem">{problem()}</pre>
        </Show>
        <CodeArea
          value={text()}
          label=".env"
          highlight={highlightEnv}
          onInput={(v) => {
            file.setText(v);
            setProblem("");
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "s") {
              e.preventDefault();
              if (dirty() && !busy()) save();
            }
          }}
        />
        <div class="ctr-editor-status">
          <span class="muted">{file.missing() ? t("ctr.envMissing") : t("ctr.envFileHint")}</span>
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

/** its containers, and if asked its volumes and its folder */
function DeleteProjectSheet(props: { project: Project; onCancel: () => void; onDone: (name: string) => void }) {
  // the list behind goes on changing while this works
  const { name, dir, file, total } = untrack(() => props.project);
  const [volumes, setVolumes] = createSignal<DockerVolume[]>([]);
  const [withVolumes, setWithVolumes] = createSignal(false);
  const [withFolder, setWithFolder] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const folder = dir && dir !== "/" && !`${homeDir()}/`.startsWith(`${dir}/`) ? dir : undefined;
  let left = total;

  onSettled(() => {
    api.volumes().then(
      (r) => setVolumes(r.volumes.filter((v) => v.project === name)),
      () => undefined
    );
  });

  async function down() {
    if (dir) {
      try {
        await api.composeAction({ name, dir, file }, "down");
        for (;;) {
          await new Promise((r) => setTimeout(r, 700));
          const j = (await api.composeJob(name, 0)).job;
          if (j?.running) continue;
          if (j && !j.success) throw new Error(j.lines.at(-1) || t("ctr.downFailed"));
          return;
        }
      } catch (e) {
        // its folder or its file is gone: its containers are enough
        if (!(e instanceof ApiError && e.status === 400)) throw e;
      }
    }
    await api.projectAction(name, "remove");
  }

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const done = await withAdmin(async () => {
        if (left) await down();
        left = 0;
        if (withVolumes()) {
          for (const v of volumes()) {
            await api.removeVolume(v.name);
            setVolumes((l) => l.filter((x) => x.name !== v.name));
          }
        }
        return true;
      });
      if (!done) return;
      if (withFolder() && folder) await api.trash([folder]);
      props.onDone(name);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={t("ctr.deleteProjectTitle", { name })} confirm={busy() ? t("ctr.deletingProject") : t("common.delete")} danger busy={busy()} error={error()} onCancel={props.onCancel} onSubmit={submit}>
      <p class="muted">{t("ctr.deleteProjectText")}</p>
      <Show when={volumes().length}>
        <label class="acct-check ctr-del-opt">
          <input type="checkbox" checked={withVolumes()} disabled={busy()} onChange={(e) => setWithVolumes(e.currentTarget.checked)} />
          <span>
            {t("ctr.deleteVolumes")}
            <small class="field-hint">
              {volumes()
                .map((v) => (v.size >= 0 ? `${v.name} (${formatSize(v.size)})` : v.name))
                .join(", ")}
            </small>
          </span>
        </label>
      </Show>
      <Show when={folder}>
        <label class="acct-check ctr-del-opt">
          <input type="checkbox" checked={withFolder()} disabled={busy()} onChange={(e) => setWithFolder(e.currentTarget.checked)} />
          <span>
            {t("ctr.trashFolder")}
            <small class="field-hint">{folder}</small>
          </span>
        </label>
      </Show>
    </Sheet>
  );
}

function NewProjectSheet(props: { taken: (name: string) => boolean; onCancel: () => void; onCreated: (p: ComposeProject) => void }) {
  const [name, setName] = createSignal("");
  const [folder, setFolder] = createSignal("");
  const [folderEdited, setFolderEdited] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");

  const dir = () => (folderEdited() ? folder() : `${homeDir()}/compose/${name() || "…"}`);
  const problem = () =>
    !name() ? "" : !PROJECT_NAME.test(name()) ? t("ctr.badName") : props.taken(name()) ? t("ctr.nameTaken") : "";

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
        const ok = await confirmAction(t("ctr.fileExists", { file }), t("ctr.useExisting"), t("ctr.useIt"));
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
    <Sheet title={t("ctr.newProjectTitle")} confirm={t("ctr.createProject")} busy={busy()} disabled={!name() || !!problem() || !dir()} error={error() || problem()} onCancel={props.onCancel} onSubmit={create}>
      <Field label={t("picker.name")} hint={t("ctr.nameHint")}>
        <TextInput value={name()} onInput={(v) => setName(v.trim())} placeholder="my-site" autofocus mono />
      </Field>
      <Field label={t("ctr.folder")} hint={t("ctr.folderHint")}>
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
              const f = await pickFolder({ title: t("ctr.chooseFolder"), directory: homeDir() });
              if (f) {
                setFolderEdited(true);
                setFolder(name() && baseName(f) !== name() ? `${f}/${name()}` : f);
              }
            }}
          >
            {t("appsapp.chooseEllipsis")}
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
  const [networks, setNetworks] = createSignal<string[]>([]);
  const [network, setNetwork] = createSignal("");

  onSettled(() => {
    api.images().then(
      (r) => setImages(r.images.flatMap((i) => i.tags).sort()),
      () => {},
    );
    api.dockerNetworks().then(
      (r) => setNetworks(r.networks.filter((n) => !n.builtin).map((n) => n.name)),
      () => {},
    );
  });

  function spec(): RunSpec | string {
    const out: RunSpec = { image: image().trim(), restart: restart() };
    if (name().trim()) out.name = name().trim();
    if (network()) out.network = network();
    out.ports = [];
    for (const p of ports()) {
      if (!p.host && !p.container) continue;
      const h = Number(p.host || p.container);
      const c = Number(p.container || p.host);
      if (!Number.isInteger(h) || !Number.isInteger(c) || h < 1 || h > 65535 || c < 1 || c > 65535) return t("ctr.badPorts");
      out.ports.push({ host: h, container: c, proto: p.proto });
    }
    out.mounts = [];
    for (const m of mounts()) {
      if (!m.source && !m.target) continue;
      if (!m.source.trim() || !m.target.trim().startsWith("/")) return t("ctr.badStorage");
      out.mounts.push({ source: m.source.trim(), target: m.target.trim(), readOnly: m.readOnly });
    }
    out.env = env()
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    for (const e of out.env) if (!/^[A-Za-z_][A-Za-z0-9_.]*=/.test(e)) return t("ctr.badEnv", { line: e });
    return out;
  }

  /** pull the image, then come back */
  async function pull(ref: string) {
    setBusy(t("ctr.pulling", { ref }));
    await withAdmin(() => api.pullImage(ref));
    for (;;) {
      await new Promise((r) => setTimeout(r, 1500));
      const p = (await api.pulls()).pulls.filter((x) => x.image === ref).at(-1);
      if (!p || p.running) continue;
      if (p.error) throw new Error(t("ctr.pullFailed", { ref, error: p.error }));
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
      setBusy(t("services.starting"));
      let r: { id: string; warning?: string } | undefined;
      try {
        r = await withAdmin(() => api.runContainer(s));
      } catch (e) {
        if (!(e instanceof ApiError && e.code === "no_image")) throw e;
        await pull(s.image);
        setBusy(t("services.starting"));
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
    <Sheet title={t("ctr.runTitle")} confirm={busy() || t("ctr.run")} busy={!!busy()} disabled={!image().trim()} error={error()} wide onCancel={props.onCancel} onSubmit={submit}>
      <div class="ctr-run">
        <div class="ctr-run-row">
          <Field label={t("ctr.image")} hint={t("ctr.imageHint")}>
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
          <Field label={t("picker.name")} hint={t("ctr.nameOptional")}>
            <TextInput value={name()} onInput={setName} placeholder="my-container" mono />
          </Field>
        </div>

        <div class="ctr-run-section">
          <div class="ctr-run-head">
            <span>{t("network.ports")}</span>
            <button type="button" class="link-btn" onClick={() => setPorts((l) => [...l, { id: ++rowSeq, host: "", container: "", proto: "tcp" }])}>
              {t("ctr.addPort")}
            </button>
          </div>
          <For each={ports()} keyed={(p) => p.id}>
            {(p) => (
              <div class="ctr-run-line">
                <input class="input mono ctr-run-port" inputmode="numeric" placeholder="8080" value={p().host} onInput={(e) => setPort(p().id, "host", e.currentTarget.value.trim())} aria-label={t("ctr.hostPort")} />
                <span class="muted">→</span>
                <input class="input mono ctr-run-port" inputmode="numeric" placeholder="80" value={p().container} onInput={(e) => setPort(p().id, "container", e.currentTarget.value.trim())} aria-label={t("ctr.innerPort")} />
                <select class="select select-small" aria-label={t("ctr.protocol")} value={p().proto} onChange={(e) => setPort(p().id, "proto", e.currentTarget.value)}>
                  <option value="tcp">TCP</option>
                  <option value="udp">UDP</option>
                </select>
                <span class="muted ctr-run-note">{t("ctr.portArrow")}</span>
                <button type="button" class="icon-btn" title={t("common.remove")} onClick={() => setPorts((l) => l.filter((x) => x.id !== p().id))}>
                  ✕
                </button>
              </div>
            )}
          </For>
        </div>

        <div class="ctr-run-section">
          <div class="ctr-run-head">
            <span>{t("ctr.storage")}</span>
            <button type="button" class="link-btn" onClick={() => setMounts((l) => [...l, { id: ++rowSeq, source: "", target: "", readOnly: false }])}>
              {t("ctr.addStorage")}
            </button>
          </div>
          <Show when={!mounts().length}>
            <p class="muted ctr-run-empty">{t("ctr.noStorage")}</p>
          </Show>
          <For each={mounts()} keyed={(m) => m.id}>
            {(m) => (
              <div class="ctr-run-line">
                <input class="input mono ctr-run-src" placeholder={t("ctr.srcPh")} value={m().source} onInput={(e) => setMount(m().id, "source", e.currentTarget.value)} aria-label={t("ctr.srcLabel")} />
                <button
                  type="button"
                  class="btn btn-small"
                  onClick={async () => {
                    const f = await pickFolder({ title: t("picker.chooseFolder"), directory: homeDir() });
                    if (f) setMount(m().id, "source", f);
                  }}
                >
                  {t("appsapp.chooseEllipsis")}
                </button>
                <span class="muted">→</span>
                <input class="input mono ctr-run-src" placeholder="/data" value={m().target} onInput={(e) => setMount(m().id, "target", e.currentTarget.value)} aria-label={t("ctr.targetLabel")} />
                <label class="acct-check">
                  <input type="checkbox" checked={m().readOnly} onChange={(e) => setMount(m().id, "readOnly", e.currentTarget.checked)} /> {t("ctr.readOnly")}
                </label>
                <button type="button" class="icon-btn" title={t("common.remove")} onClick={() => setMounts((l) => l.filter((x) => x.id !== m().id))}>
                  ✕
                </button>
              </div>
            )}
          </For>
        </div>

        <div class="ctr-run-row">
          <Field label={t("ctr.environment")} hint={t("ctr.envHint")}>
            <textarea class="input mono ctr-run-env" rows={3} spellcheck={false} placeholder="TZ=Europe/Paris" value={env()} onInput={(e) => setEnv(e.currentTarget.value)} />
          </Field>
          <Field label={t("updates.restart")} hint={t("ctr.restartHint")}>
            <select class="select" value={restart()} onChange={(e) => setRestart(e.currentTarget.value as NonNullable<RunSpec["restart"]>)}>
              <option value="unless-stopped">{t("ctr.unlessStopped")}</option>
              <option value="always">{t("server.always")}</option>
              <option value="on-failure">{t("ctr.onFailure")}</option>
              <option value="no">{t("server.never")}</option>
            </select>
          </Field>
        </div>
        <Show when={networks().length}>
          <Field label={t("ctr.network")}>
            <select class="select" value={network()} onChange={(e) => setNetwork(e.currentTarget.value)}>
              <option value="">{t("ctr.defaultNetwork")}</option>
              <For each={networks()}>{(n) => <option value={n}>{n}</option>}</For>
            </select>
          </Field>
        </Show>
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
            if (p.error) toast(t("ctr.pullFailed", { ref: p.image, error: p.error }), "error");
            else toast(t("ctr.pulled", { ref: p.image }));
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
    const image = await askText(t("ctr.pullTitle"), "", { message: t("ctr.pullHint"), confirm: t("ctr.pull") });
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
      t("ctr.removeTitle", { name }),
      im.containers ? t("ctr.imageInUse", { count: im.containers }) : t("ctr.canPullAgain"),
      t("common.remove"),
      true,
    );
    if (!ok) return;
    try {
      await withAdmin(() => api.removeImage(im.id, im.tags.length + (im.keptFor?.length ?? 0) > 1));
      load();
    } catch (e) {
      toastError(e);
    }
  }

  async function prune() {
    const ok = await confirmAction(t("ctr.pruneImagesTitle"), t("ctr.pruneImagesText"), t("common.remove"), true);
    if (!ok) return;
    try {
      const r = await withAdmin(() => api.dockerPrune("images", true));
      if (r) toast(r.removed ? t("ctr.layersRemoved", { count: r.removed, size: formatSize(r.space) }) : t("ctr.noUnusedImage"));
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
      <Toolbar title={t("ctr.imagesTitle")} subtitle={list() ? `${t("ctr.images", { count: (list() ?? []).length })} · ${formatSize(total())}` : t("common.loading")}>
        <button class="btn btn-small btn-primary" onClick={pull}>
          <IconPlus size={12} /> {t("ctr.pullEllipsis")}
        </button>
        <button
          class="icon-btn"
          title={t("users.more")}
          onClick={(e) => openMenuAt(e.currentTarget, [{ label: t("ctr.runEllipsis"), action: props.onRun }, "separator", { label: t("ctr.removeUnused"), action: prune }])}
        >
          ⋯
        </button>
        <SearchField value={query()} onInput={setQuery} placeholder={t("ctr.searchImages")} />
      </Toolbar>
      <div class="ctr-list">
        <For each={pulls().filter((p) => p.running)}>
          {(p) => (
            <div class="ctr-pull">
              <span class="ctr-spinner" />
              {tAround("ctr.pullingImage", "ref")[0]}
              <strong>{p.image}</strong>
              {tAround("ctr.pullingImage", "ref")[1]}
            </div>
          )}
        </For>
        <Show when={list()} fallback={<div class="placeholder">{t("common.loading")}</div>}>
          <Show when={shown().length} fallback={<div class="placeholder">{(list() ?? []).length ? t("ctr.noImageMatch") : t("ctr.noImage")}</div>}>
            <div class="upd-rows">
              <For each={shown()} keyed={(im) => im.id}>
                {(im) => (
                  <div class="ctr-row ctr-img">
                    <span class="ctr-name">
                      <strong>{im().tags[0] ?? "<untagged>"}</strong>
                      <span class="muted ctr-image">
                        {shortId(im().id)}
                        {im().keptFor ? ` · ${t("ctr.keptFor", { names: im().keptFor!.join(", ") })}` : ""}
                        {im().tags.length > 1 ? ` · ${t("ctr.alsoTags", { tags: im().tags.slice(1).join(", ") })}` : ""}
                      </span>
                    </span>
                    <span class="ctr-num">{formatSize(im().size)}</span>
                    <span class="ctr-status muted">{formatDate(im().created)}</span>
                    <span class={["ctr-use", { muted: !im().containers }]}>{im().containers ? t("ctr.containers", { count: im().containers }) : t("ctr.unused")}</span>
                    <span class="ctr-acts">
                      <button class="link-btn link-danger" onClick={() => remove(im())}>
                        {t("common.remove")}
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
    const ok = await confirmAction(t("ctr.removeVolumeTitle", { name: v.anonymous ? shortId(v.name) : v.name }), t("ctr.volumeText"), t("common.remove"), true);
    if (!ok) return;
    try {
      await withAdmin(() => api.removeVolume(v.name));
      load();
    } catch (e) {
      toastError(e);
    }
  }

  async function prune() {
    const ok = await confirmAction(t("ctr.pruneVolumesTitle"), t("ctr.pruneVolumesText"), t("common.remove"), true);
    if (!ok) return;
    try {
      const r = await withAdmin(() => api.dockerPrune("volumes", true));
      if (r) toast(r.removed ? t("ctr.volumesRemoved", { count: r.removed, size: formatSize(r.space) }) : t("ctr.noUnusedVolume"));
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
      <Toolbar title={t("ctr.volumesTitle")} subtitle={list() ? t("ctr.volumes", { count: (list() ?? []).length }) : t("ctr.measuring")}>
        <button class="btn btn-small" onClick={prune}>
          {t("ctr.removeUnused")}
        </button>
        <SearchField value={query()} onInput={setQuery} placeholder={t("ctr.searchVolumes")} />
      </Toolbar>
      <div class="ctr-list">
        <Show when={list()} fallback={<div class="placeholder">{t("ctr.measuring")}</div>}>
          <Show when={shown().length} fallback={<div class="placeholder">{(list() ?? []).length ? t("ctr.noVolumeMatch") : t("ctr.noVolume")}</div>}>
            <div class="upd-rows">
              <For each={shown()} keyed={(v) => v.name}>
                {(v) => (
                  <div class="ctr-row ctr-img">
                    <span class="ctr-name">
                      <strong>{v().anonymous ? t("ctr.anonymous", { id: shortId(v().name) }) : v().name}</strong>
                      <span class="muted ctr-image" title={v().mountpoint}>
                        {v().project ? `Compose ${v().project} · ` : ""}
                        {v().mountpoint}
                      </span>
                    </span>
                    <span class="ctr-num">{v().size >= 0 ? formatSize(v().size) : "—"}</span>
                    <span class={["ctr-use", { muted: !v().containers }]}>{v().containers ? t("ctr.containers", { count: v().containers }) : t("ctr.unused")}</span>
                    <span class="ctr-acts">
                      <button class="link-btn link-danger" onClick={() => remove(v())}>
                        {t("common.remove")}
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
