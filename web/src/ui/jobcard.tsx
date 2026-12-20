// The package manager's current or last job: what it does, its progress,
// and its output on demand. Shared by Software Update and Packages.
import { createEffect, createSignal, Show } from "solid-js";
import { formatDate, type PackageJob } from "../api";
import { adminUnlocked, requestAdmin } from "../admin";
import { dismissJobCard, jobCardShown, jobLabel, loadFullJobLog, packageJob, packageJobLog } from "../packages";

function title(j: PackageJob) {
  const what = jobLabel(j);
  if (j.running)
    return { refresh: "Checking for updates…", upgrade: "Installing updates…", update: "Installing updates…", install: `Installing ${what}…`, remove: `Removing ${what}…` }[j.kind];
  if (j.success) return { refresh: "Check finished", upgrade: "Updates installed", update: "Updates installed", install: `Installed ${what}`, remove: `Removed ${what}` }[j.kind];
  return {
    refresh: "Checking for updates failed",
    upgrade: "Installing updates failed",
    update: "Installing updates failed",
    install: `Installing ${what} failed`,
    remove: `Removing ${what} failed`,
  }[j.kind];
}

/** download then the rest, as one bar (each counts from 0 to 100); -1: unknown */
function progress(j: PackageJob) {
  if (!j.running) return 100;
  if (j.percent < 0) return -1;
  if (j.kind === "refresh") return j.percent;
  return j.phase.startsWith("Downloading") ? j.percent * 0.3 : 30 + j.percent * 0.7;
}

export default function JobCard() {
  const [details, setDetails] = createSignal(false);
  let logEl: HTMLPreElement | undefined;
  let stick = true; // follow the end of the output unless scrolled up

  createEffect(
    () => packageJobLog().length,
    () => {
      if (stick) requestAnimationFrame(() => logEl && (logEl.scrollTop = logEl.scrollHeight));
    },
  );

  return (
    <Show when={jobCardShown() && packageJob()}>
      {(j) => (
        <section class={["upd-job", { failed: !j().running && !j().success }]}>
          <div class="upd-job-line">
            <strong class="upd-job-title">{title(j())}</strong>
            <span class="muted upd-phase">
              {j().running ? j().phase : j().finished ? formatDate(j().finished) : ""}
              <Show when={!j().running && !j().success && j().exitCode}> · exit code {j().exitCode}</Show>
            </span>
            <span class="toolbar-spacer" />
            <button
              class="link-btn"
              onClick={() => {
                const open = !details(); // setters apply on the next microtask
                setDetails(open);
                stick = true;
                if (open && !packageJobLog().length) loadFullJobLog();
              }}
            >
              {details() ? "Hide Details" : "Show Details"}
            </button>
            <Show when={!j().running}>
              <button class="link-btn upd-dismiss" onClick={dismissJobCard}>
                Dismiss
              </button>
            </Show>
          </div>
          <Show when={j().running}>
            <div class={["meter", "upd-meter", { indeterminate: progress(j()) < 0 }]} role="progressbar" aria-valuenow={progress(j()) < 0 ? undefined : Math.round(progress(j()))} aria-valuemin={0} aria-valuemax={100}>
              <div class="meter-fill" style={{ width: progress(j()) < 0 ? undefined : `${Math.max(3, progress(j()))}%` }} />
            </div>
          </Show>
          <Show when={details()}>
            <Show
              when={adminUnlocked()}
              fallback={
                <p class="muted upd-nolog">
                  The details are in the system journal.{" "}
                  <button class="link-btn" onClick={() => requestAdmin().then((ok) => void (ok && loadFullJobLog()))}>
                    Unlock to see them
                  </button>
                </p>
              }
            >
              <pre
                class="upd-log"
                ref={logEl}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  stick = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
                }}
              >
                {packageJobLog().join("\n") || "No output yet."}
              </pre>
            </Show>
          </Show>
        </section>
      )}
    </Show>
  );
}
