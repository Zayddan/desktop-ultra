// Software Update: what apt or dnf can update, checking for updates, installing
// them (all or some), and restarting when an update needs it. The work runs
// on the server in its own systemd unit, so closing this window (or the
// browser) doesn't stop it; reopening the app picks the job up again.
import { createSignal, For, onSettled, Show } from "solid-js";
import { api, formatDate, type DuUpdateInfo, type PackageUpdate } from "../api";
import { withAdmin } from "../admin";
import { jobRunning, loadUpdates, onJobDone, setDuUpdate, startPackageJob, updatesInfo } from "../packages";
import JobCard from "../ui/jobcard";
import { BrandIcon, IconWarning } from "../ui/icons";
import { confirmAction, toast, toastError } from "../ui/overlays";
import { Toolbar } from "../ui/frame";
import type { WinState } from "../wm/store";
import { useMenus } from "../wm/menus";

export default function Updates(props: { win: WinState }) {
  const [error, setError] = createSignal("");
  const [selected, setSelected] = createSignal<Set<string>>(new Set());
  const [osName, setOsName] = createSignal("");

  const info = updatesInfo;
  const ups = () => info()?.updates ?? [];
  const security = () => ups().filter((u) => u.security);
  const others = () => ups().filter((u) => !u.security);
  const running = jobRunning;
  const chosen = () => [...new Set(ups().filter((u) => selected().has(u.name)).map((u) => u.name))];

  async function load() {
    const d = await loadUpdates();
    if (!d) {
      setError("Couldn't read the available updates.");
      return;
    }
    setError("");
    // drop from the selection what isn't listed any more
    setSelected((s) => new Set(d.updates.filter((u) => s.has(u.name)).map((u) => u.name)));
  }

  async function start(kind: "refresh" | "upgrade" | "update", packages?: string[]) {
    if ((await startPackageJob(kind, packages)) && kind !== "refresh") setSelected(new Set<string>());
  }

  async function reboot() {
    const ok = await confirmAction(
      "Restart the server now?",
      "Everyone using it is disconnected, and services stop until it's back. Desktop Ultra reconnects when the server is up again.",
      "Restart",
      true,
    );
    if (!ok) return;
    try {
      if ((await withAdmin(() => api.reboot().then(() => true))) === true) toast("The server is restarting…");
    } catch (e) {
      toastError(e);
    }
  }

  function toggle(name: string, on: boolean) {
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(name);
      else n.delete(name);
      return n;
    });
  }

  onSettled(() => {
    load();
    api.sysInfo().then((s) => setOsName(s.os), () => {});
    return onJobDone(() => load());
  });

  useMenus(() => props.win, () => {
    const managed = !!info()?.manager;
    return [
      {
        label: "Update",
        items: () => [
          { label: "Check for Updates", disabled: !managed || running(), action: () => start("refresh") },
          "separator",
          { label: "Update All", disabled: !managed || running() || !ups().length, action: () => start("upgrade") },
          {
            label: chosen().length ? `Update ${chosen().length} Selected` : "Update Selected",
            disabled: !managed || running() || !chosen().length,
            action: () => start("update", chosen()),
          },
          "separator",
          { label: "Select All", disabled: !ups().length, action: () => setSelected(new Set(ups().map((u) => u.name))) },
          { label: "Select None", disabled: !chosen().length, action: () => setSelected(new Set<string>()) },
          "separator",
          { label: "Restart Server…", disabled: running(), action: reboot },
        ],
      },
    ];
  });

  const headline = () => {
    const d = info();
    if (!d) return "Software Update";
    if (!d.manager) return "Software Update";
    const n = ups().length;
    return n ? `${n} Update${n > 1 ? "s" : ""} Available` : "Your Server Is Up to Date";
  };

  return (
    <div class="upd">
      <Toolbar
        app="updates"
        title={headline()}
        subtitle={
          <>
            {osName()}
            <Show when={info()?.manager}>
              {osName() ? " · " : ""}Last checked: {formatDate(info()!.lastCheck)}
            </Show>
          </>
        }
      >
        <Show when={info()?.manager}>
          <button class="btn btn-small" disabled={running()} onClick={() => start("refresh")}>
            Check Now
          </button>
          <Show when={ups().length}>
            <Show
              when={chosen().length}
              fallback={
                <button class="btn btn-small btn-primary" disabled={running()} onClick={() => start("upgrade")}>
                  Update All
                </button>
              }
            >
              <button class="btn btn-small btn-primary" disabled={running()} onClick={() => start("update", chosen())}>
                Update {chosen().length} Selected
              </button>
            </Show>
          </Show>
        </Show>
      </Toolbar>

      <Show when={error()}>
        <div class="banner banner-err">
          <IconWarning size={16} />
          <span>{error()}</span>
        </div>
      </Show>

      <Show when={info()?.rebootRequired}>
        <div class="banner upd-reboot">
          <IconWarning size={16} />
          <span>
            <strong>Restart required.</strong> Some updates take effect only after the server restarts
            <Show when={info()?.rebootPackages?.length}> ({info()!.rebootPackages!.join(", ")})</Show>.
          </span>
          <button class="btn btn-small" disabled={running()} onClick={reboot}>
            Restart…
          </button>
        </div>
      </Show>

      <DuCard />

      <JobCard />

      <div class="upd-list">
        <Show when={info()} fallback={<div class="placeholder">Loading…</div>}>
          <Show
            when={info()!.manager}
            fallback={<div class="placeholder">This server uses neither apt nor dnf: software updates aren't supported on it yet.</div>}
          >
            <Show
              when={ups().length}
              fallback={
                <div class="upd-empty">
                  <svg viewBox="0 0 48 48" width="56" height="56" aria-hidden="true">
                    <circle cx="24" cy="24" r="21" fill="none" stroke="var(--accent)" stroke-width="3" />
                    <path d="M15 24.5l6 6 12-13" fill="none" stroke="var(--accent)" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                  <p>All packages are up to date.</p>
                  <p class="muted">The list of updates comes from the last check. Check Now to look again.</p>
                </div>
              }
            >
              <Section title="Security Updates" items={security()} selected={selected()} disabled={running()} onToggle={toggle} onAll={(names, on) => names.forEach((n) => toggle(n, on))} />
              <Section title="Other Updates" items={others()} selected={selected()} disabled={running()} onToggle={toggle} onAll={(names, on) => names.forEach((n) => toggle(n, on))} />
            </Show>
          </Show>
        </Show>
      </div>
    </div>
  );
}

function DuCard() {
  const [info, setInfo] = createSignal<DuUpdateInfo>();
  const [busy, setBusy] = createSignal(false);
  const [restarting, setRestarting] = createSignal(false);
  let timer: number | undefined;

  const job = () => info()?.job;
  const updating = () => restarting() || !!job()?.running;
  const failed = () => {
    const j = job();
    return !!j && !j.running && !j.success && Date.now() - j.started < 3600_000;
  };

  async function load(refresh = false) {
    try {
      const d = await api.duUpdate(refresh);
      setInfo(d);
      setDuUpdate(d);
      if (d.job?.running) follow();
    } catch {
      /* the card stays hidden */
    }
  }

  // The service restarts at the end of the update: from then on the old page
  // can't reach its session, so wait for the server to answer again and reload.
  function follow() {
    if (timer) return;
    let down = false;
    timer = window.setInterval(async () => {
      if (down) {
        try {
          await api.hello();
          location.reload();
        } catch {}
        return;
      }
      try {
        const d = await api.duUpdate();
        setInfo(d);
        if (d.job && !d.job.running) {
          clearInterval(timer);
          timer = undefined;
          setRestarting(false);
          if (d.job.success) location.reload();
        }
      } catch {
        down = true;
        setRestarting(true);
      }
    }, 1500);
  }

  async function update() {
    const v = info()?.latest?.version;
    if (!v) return;
    const ok = await confirmAction(
      `Update Desktop Ultra to ${v}?`,
      "Desktop Ultra restarts at the end: everyone using it is disconnected for a few seconds, then this page reloads. Open windows aren't kept.",
      "Update",
    );
    if (!ok) return;
    setBusy(true);
    try {
      if ((await withAdmin(() => api.startDuUpdate(v).then(() => true))) === true) {
        setRestarting(true);
        follow();
      }
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    setBusy(true);
    await load(true);
    setBusy(false);
  }

  onSettled(() => {
    load();
    return () => clearInterval(timer);
  });

  const status = () => {
    const d = info()!;
    if (updating()) return "Updating… Desktop Ultra will restart, then this page reloads.";
    if (failed()) return "The last update failed: nothing was changed.";
    if (d.dev) return "Development build: it doesn't update itself.";
    if (d.newer) return `Version ${d.latest!.version} is available.`;
    if (d.error) return d.error.charAt(0).toUpperCase() + d.error.slice(1) + ".";
    return "Up to date.";
  };

  return (
    <Show when={info()}>
      <div class={["upd-du", { failed: failed() }]}>
        <BrandIcon size={36} />
        <div class="upd-du-text">
          <span class="upd-name">Desktop Ultra {info()!.current}</span>
          <span class="upd-sum muted">
            {status()}
            <Show when={info()!.newer && info()!.latest?.url && !updating()}>
              {" "}
              <a href={info()!.latest!.url} target="_blank" rel="noreferrer">
                What's new
              </a>
            </Show>
          </span>
        </div>
        <Show when={!info()!.dev && !updating()}>
          <Show
            when={info()!.newer}
            fallback={
              <button class="btn btn-small" disabled={busy()} onClick={check}>
                Check
              </button>
            }
          >
            <button class="btn btn-small btn-primary" disabled={busy()} onClick={update}>
              Update to {info()!.latest!.version}
            </button>
          </Show>
        </Show>
        <Show when={updating()}>
          <span class="spinner" aria-hidden="true" />
        </Show>
      </div>
      <Show when={failed() && job()!.lines?.length}>
        <pre class="upd-log upd-du-log">{job()!.lines.slice(-12).join("\n")}</pre>
      </Show>
    </Show>
  );
}

function Section(props: {
  title: string;
  items: PackageUpdate[];
  selected: Set<string>;
  disabled: boolean;
  onToggle: (name: string, on: boolean) => void;
  onAll: (names: string[], on: boolean) => void;
}) {
  const all = () => props.items.length > 0 && props.items.every((u) => props.selected.has(u.name));
  return (
    <Show when={props.items.length}>
      <section class="upd-section">
        <h3 class="pref-title upd-section-title">
          <label class="acct-check">
            <input
              type="checkbox"
              checked={all()}
              disabled={props.disabled}
              onChange={(e) => props.onAll(props.items.map((u) => u.name), e.currentTarget.checked)}
              aria-label={`Select all ${props.title.toLowerCase()}`}
            />
          </label>
          {props.title}
          <span class="muted"> · {props.items.length}</span>
        </h3>
        <div class="upd-rows">
          <For each={props.items} keyed={(u) => `${u.name}.${u.arch}`}>
            {(u) => (
              <label class={["upd-row", { selected: props.selected.has(u().name) }]}>
                <input type="checkbox" checked={props.selected.has(u().name)} disabled={props.disabled} onChange={(e) => props.onToggle(u().name, e.currentTarget.checked)} />
                <span class="upd-pkg">
                  <span class="upd-name">{u().name}</span>
                  <span class="upd-sum muted">{u().summary || u().origin}</span>
                </span>
                <span class="upd-ver" title={`${u().from} → ${u().to} (${u().origin}, ${u().arch})`}>
                  <span class="muted">{u().from}</span> → {u().to}
                </span>
              </label>
            )}
          </For>
        </div>
      </section>
    </Show>
  );
}
