// The package manager's current or last job: what it does, its progress,
// and its output on demand. Shared by Software Update and Packages.
import { createEffect, onSettled, Show } from "solid-js";
import { formatDate, type PackageJob } from "../api";
import { adminUnlocked, requestAdmin } from "../admin";
import { dismissJobCard, jobCardShown, jobDetails, jobLabel, loadFullJobLog, packageJob, packageJobLog, setJobDetails } from "../packages";
import { t } from "../i18n";

function title(j: PackageJob) {
  const what = jobLabel(j);
  const kind = j.kind === "update" ? "upgrade" : j.kind;
  return t(`jobs.${j.running ? "running" : j.success ? "done" : "failed"}.${kind}`, { what });
}

/** download then the rest, as one bar (each counts from 0 to 100); -1: unknown */
function progress(j: PackageJob) {
  if (!j.running) return 100;
  if (j.percent < 0) return -1;
  if (j.kind === "refresh") return j.percent;
  return j.phase.startsWith("Downloading") ? j.percent * 0.3 : 30 + j.percent * 0.7;
}

export default function JobCard() {
  let logEl: HTMLPreElement | undefined;
  let stick = true; // follow the end of the output unless scrolled up

  // left with its details open: a job that went well doesn't show again
  onSettled(() => () => {
    if (packageJob()?.success) dismissJobCard();
  });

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
              <Show when={!j().running && !j().success && j().exitCode}> · {t("jobs.exitCode", { code: j().exitCode! })}</Show>
            </span>
            <span class="toolbar-spacer" />
            <button
              class="link-btn"
              onClick={() => {
                const open = !jobDetails(); // setters apply on the next microtask
                setJobDetails(open);
                stick = true;
                if (open && !packageJobLog().length) loadFullJobLog();
              }}
            >
              {jobDetails() ? t("jobs.hideDetails") : t("jobs.showDetails")}
            </button>
            <Show when={!j().running}>
              <button class="link-btn upd-dismiss" onClick={dismissJobCard}>
                {t("jobs.dismiss")}
              </button>
            </Show>
          </div>
          <Show when={j().running}>
            <div class={["meter", "upd-meter", { indeterminate: progress(j()) < 0 }]} role="progressbar" aria-valuenow={progress(j()) < 0 ? undefined : Math.round(progress(j()))} aria-valuemin={0} aria-valuemax={100}>
              <div class="meter-fill" style={{ width: progress(j()) < 0 ? undefined : `${Math.max(3, progress(j()))}%` }} />
            </div>
          </Show>
          <Show when={jobDetails()}>
            <Show
              when={adminUnlocked()}
              fallback={
                <p class="muted upd-nolog">
                  {t("jobs.inJournal")}{" "}
                  <button class="link-btn" onClick={() => requestAdmin().then((ok) => void (ok && loadFullJobLog()))}>
                    {t("jobs.unlockToSee")}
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
                {packageJobLog().join("\n") || t("jobs.noOutput")}
              </pre>
            </Show>
          </Show>
        </section>
      )}
    </Show>
  );
}
